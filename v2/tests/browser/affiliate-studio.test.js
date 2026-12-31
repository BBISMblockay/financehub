/* Affiliate Studio in a real browser: the staff page (v2/affiliates/index.html)
 * and the three affiliate-facing pages (join, portal, apply), against the
 * stubbed Supabase and a stubbed affiliate-portal function.
 *
 * What it proves:
 *   - every tab of the staff page renders from fixture rows without a page error;
 *   - a base SILO could not measure renders as a dash, never as $0;
 *   - a member who cannot manage sees no write buttons (the database refuses
 *     anyway; this is the page not offering what will fail);
 *   - the "how each part works" labels follow the data (verified / manual /
 *     simulated / waiting / unconfigured);
 *   - the affiliate pages strip the token from the address bar, render the
 *     brand's terms as text (an <img onerror> in the terms stays inert), send
 *     the version shown when accepting, and offer renewal on an expired link;
 *   - the affiliate pages carry no SILO navigation.
 *
 * Mutations (each must fail at least one assertion):
 *   AFFILIATE_UI_MUTATION=discnotkept   a Discovery creator pressed this visit drops off the list
 *   AFFILIATE_UI_MUTATION=custnotkept   a customer find pressed this visit drops off the list
 *   AFFILIATE_UI_MUTATION=custnoundo    Not a fit on a customer find has no Undo
 *   AFFILIATE_UI_MUTATION=custallnarrow the All chip leaves finds out
 *   AFFILIATE_UI_MUTATION=keptstalelabel a kept label survives a reload that shows the press did not apply
 *   AFFILIATE_UI_MUTATION=keptredacted  a kept find comes back after its customer was erased
 *   AFFILIATE_UI_MUTATION=reacharchive  a find archived while selected is still added to outreach
 *   AFFILIATE_UI_MUTATION=blocksalwayson SILO's coupon list is copied in switched ON
 *   AFFILIATE_UI_MUTATION=blocksnoapply  a rule is switched on and the ledger is left until tonight
 *   AFFILIATE_UI_MUTATION=blockspaidlabel commission already paid out reads as not paid
 *   AFFILIATE_UI_MUTATION=blocksloudfail a workspace without the migration is told something failed
 *   AFFILIATE_UI_MUTATION=suggestalwayson a suggestion writes a rule already switched on
 *   AFFILIATE_UI_MUTATION=suggestnowhy   a suggestion is offered with no evidence behind it
 *   AFFILIATE_UI_MUTATION=suggestloudfail  a workspace without the suggestions is told something failed
 *   AFFILIATE_UI_MUTATION=endnoshopify ending an affiliate leaves their code working in Shopify
 *   AFFILIATE_UI_MUTATION=endretry    a retry after a half-done ending never reaches Shopify
 *   AFFILIATE_UI_MUTATION=poststate   a post dialog offers decisions the server refuses for that state
 *   AFFILIATE_UI_MUTATION=postbulk    a list of turned-down posts is offered Pay
 *   AFFILIATE_UI_MUTATION=nullzero    an unknown money amount renders as $0.00
 *   AFFILIATE_UI_MUTATION=termshtml   the program terms are rendered as HTML
 *   AFFILIATE_UI_MUTATION=tokenurl    the token is left in the address bar
 *   AFFILIATE_UI_MUTATION=silentswitch a link from the brand's team hides the menu with no way forward
 *   AFFILIATE_UI_MUTATION=codeblame   the banner blames a missing code when the store address is missing
 *   AFFILIATE_UI_MUTATION=membergate  a member is shown the manager buttons
 *   AFFILIATE_UI_MUTATION=linkuisave  the pay-on-links setting never leaves the form
 *   AFFILIATE_UI_MUTATION=linkuishown the pay-on-links rows show before the columns exist
 *   AFFILIATE_UI_MUTATION=strandedrow a draft whose link was minted but never copied is left with only Mark sent
 *   AFFILIATE_UI_MUTATION=copyfailsent a refused clipboard marks the draft sent anyway
 *   AFFILIATE_UI_MUTATION=relinkonepress a replacement link is minted on the first press, with no confirmation
 *   AFFILIATE_UI_MUTATION=exportlocal the payout file is built from the page's
 *                                     rows instead of what the database claimed
 *   AFFILIATE_UI_MUTATION=exportctx   the export reads the program after the claim,
 *                                     so a program switch mid-claim mislabels it
 *   AFFILIATE_UI_MUTATION=periodtotal a period total is summed from the 300
 *                                     ledger lines the page holds
 *   AFFILIATE_UI_MUTATION=sendwhileopen a payout with an attempt in flight is offered another Send
 *   AFFILIATE_UI_MUTATION=sendnoaddress a payout is offered Send before the affiliate gave an address
 *   AFFILIATE_UI_MUTATION=connflag   the page looks for a `connected` flag the status view does not have
 *   AFFILIATE_UI_MUTATION=nostalereload a failed send leaves the row offering Send over stale data
 *   AFFILIATE_UI_MUTATION=sandboxlabel a sandbox send is presented as a real payment
 *   AFFILIATE_UI_MUTATION=logoignored the join and portal pages ignore the company logo
 *   AFFILIATE_UI_MUTATION=logoanyurl  the pages show a logo from any address
 *   AFFILIATE_UI_MUTATION=seednopathui a product with no store page is never offered at the seeding price
 *   AFFILIATE_UI_MUTATION=seedstick   a product asked for keeps offering the button
 *   AFFILIATE_UI_MUTATION=feedhtml    a shared item's title is rendered as HTML in the portal
 *   AFFILIATE_UI_MUTATION=badgenone   a creator who never bought is badged a past customer too
 *   AFFILIATE_UI_MUTATION=calpast     the calendar keeps drops whose date has passed
 *   AFFILIATE_UI_MUTATION=adnoimage   sharing an ad does not publish its picture for affiliates
 *   AFFILIATE_UI_MUTATION=pendingactive a code for the AI to create is saved as already live
 *   AFFILIATE_UI_MUTATION=codestate   code badges judge dates by UTC, not the company's own day
 *   AFFILIATE_UI_MUTATION=autocodeold settings sends the automatic-code field before the column exists
 *   AFFILIATE_UI_MUTATION=todocodes   the To do list leaves out codes waiting on the AI
 *   AFFILIATE_UI_MUTATION=todomoney   payouts to approve are listed for someone who cannot approve money
 *   AFFILIATE_UI_MUTATION=photonone   a creator's researched photo is not shown on their card
 *   AFFILIATE_UI_MUTATION=photoaff    an affiliate's card ignores the photo of the prospect they came from
 *   AFFILIATE_UI_MUTATION=photobroken a photo that no longer loads leaves an empty square, not the initials
 *   AFFILIATE_UI_MUTATION=photopng    the portal uploads the rep's photo as it is, not a small square JPEG
 *   AFFILIATE_UI_MUTATION=photostuck   removing the photo leaves it on the card
 *   AFFILIATE_UI_MUTATION=affownphoto an affiliate's card ignores the photo the rep set in the portal
 *   AFFILIATE_UI_MUTATION=sillodraft  a new draft ignores the program's own outreach message
 *   AFFILIATE_UI_MUTATION=lanelist    Outreach draws every waiting person at once, not one card
 *   AFFILIATE_UI_MUTATION=lanestuck   a person just sent to stays in front of you, no next person
 *   AFFILIATE_UI_MUTATION=lanenowork  the card no longer says what SILO does and what you do
 *   AFFILIATE_UI_MUTATION=laneskipnoop Skip leaves the same person in front of you
 *   AFFILIATE_UI_MUTATION=laneappsout an applicant is left out of the outreach line
 *   AFFILIATE_UI_MUTATION=lanerawlink the card shows {signup_link} instead of naming their link
 *   AFFILIATE_UI_MUTATION=lanefiltered the Queue's channel filter drops people out of the line
 *   AFFILIATE_UI_MUTATION=lanenotfitswallow a failed Not a fit message close is reported as done
 *   AFFILIATE_UI_MUTATION=lanesendcopy  a connected mailbox is ignored and the card still asks you to copy
 *   AFFILIATE_UI_MUTATION=lanesendundo  an email SILO sent offers an Undo that cannot call it back
 *   AFFILIATE_UI_MUTATION=lanesendmsg   a refused send hides the runner's reason behind a status code
 *   AFFILIATE_UI_MUTATION=earlyrender a tab pressed before the first read throws
 *   AFFILIATE_UI_MUTATION=laneconnectoff the mailbox strip shows where the workspace has actions off
 *   AFFILIATE_UI_MUTATION=maillapsedhidden a mailbox signed out at the vendor is not shown, so it cannot be signed in again
 *   AFFILIATE_UI_MUTATION=mailfrom      Connect in Studio does not return to Studio
 *   AFFILIATE_UI_MUTATION=mailreturn    coming back from a sign-in neither lands on Outreach nor says so
 *   AFFILIATE_UI_MUTATION=mailnostrip   Outreach does not show whose mailbox SILO sends from
 *   AFFILIATE_UI_MUTATION=laneemailnomove an email added on a DM card leaves their message a DM
 *   AFFILIATE_UI_MUTATION=editnomovehelper editing a creator's email leaves their waiting message a DM
 *   AFFILIATE_UI_MUTATION=laneasknone  a sent DM waiting on their email leaves the line
 *   AFFILIATE_UI_MUTATION=laneaskmove  their reply rewrites the sent DM instead of writing an email
 *   AFFILIATE_UI_MUTATION=laneaskrefused a reply whose email the database refused to queue is called ready to send
 *   AFFILIATE_UI_MUTATION=laneemailbad  a mistyped email on a DM card is saved anyway
 *   AFFILIATE_UI_MUTATION=lanesendaihides a connected AI app hides Send and next from a person with a mailbox
 *   AFFILIATE_UI_MUTATION=lanesendqundo the Queue offers Undo for an email SILO sent
 *   AFFILIATE_UI_MUTATION=lanesendvia   with two mailboxes, the one pressed is not the one asked for
 *   AFFILIATE_UI_MUTATION=claimany   claiming one drop marks a different one
 *   AFFILIATE_UI_MUTATION=launchpushui a launch card lists its products again
 *   AFFILIATE_UI_MUTATION=ordersrestart Show more asks for the first page again
 *   AFFILIATE_UI_MUTATION=ordersshut   Show more closes an order the rep had opened
 *   AFFILIATE_UI_MUTATION=ordersgid    an order with no shop number shows its raw store id
 *   AFFILIATE_UI_MUTATION=qcodesall   Make codes gives a second code to an affiliate who has one
 *   AFFILIATE_UI_MUTATION=qpayanycur  Build payouts includes balances in another currency
 *   AFFILIATE_UI_MUTATION=adjdupe     a hand-typed adjustment identical to a recent one is written without a word
 *   AFFILIATE_UI_MUTATION=autopaymoney the Friday auto-pay switch is live for someone who cannot approve money
 *   AFFILIATE_UI_MUTATION=autopayearly the Friday auto-pay switch is shown before its columns exist
 *   AFFILIATE_UI_MUTATION=listnophoto the list view drops the photos
 *   AFFILIATE_UI_MUTATION=bulkunsent  a refused invite in a bulk approval is dropped silently
 *   AFFILIATE_UI_MUTATION=addlinkhidden a refused invite for someone added by hand puts the link on a hidden tab
 *   AFFILIATE_UI_MUTATION=grantall    a grant made for one program is made for every program
 *   AFFILIATE_UI_MUTATION=grantlabel  a grant that covers one program is listed as covering all
 *   AFFILIATE_UI_MUTATION=mgrhard     the grant list is blank where program_id is not applied yet
 *   AFFILIATE_UI_MUTATION=whoeveryone a share named for some creators still says everyone sees it
 *   AFFILIATE_UI_MUTATION=audsilent   an audience that could not be read is treated as nobody named
 *   AFFILIATE_UI_MUTATION=audknown    the page offers to change an audience it never read
 *   AFFILIATE_UI_MUTATION=whoprecheck the audience dialog opens with everyone ticked, changing what the share means
 *   AFFILIATE_UI_MUTATION=whoscope    a save replaces the whole audience, not only the creators it offered
 *   AFFILIATE_UI_MUTATION=personprog a program they are already in is offered again
 *   AFFILIATE_UI_MUTATION=affpaged    the creator list is not read paged, so a big program is cut at one page
 *   AFFILIATE_UI_MUTATION=whoended    a creator who left the program is offered a share
 *   AFFILIATE_UI_MUTATION=findbuttons a search matches a row's button labels
 *   AFFILIATE_UI_MUTATION=findhits    the search says nothing about the other tabs
 *   AFFILIATE_UI_MUTATION=findlist    a queue list ignores the search
 *   AFFILIATE_UI_MUTATION=dsortnone   Discovery's sort headers do nothing
 *   AFFILIATE_UI_MUTATION=dfiltnone   Discovery's Has email filter does nothing
 *   AFFILIATE_UI_MUTATION=moneyprog   Money works one program at a time again
 *   AFFILIATE_UI_MUTATION=homenotfirst Studio opens on People, not Overview
 *   AFFILIATE_UI_MUTATION=dmmarksfirst the first DM press marks it sent
 *   AFFILIATE_UI_MUTATION=pressnoline  a press that worked says nothing on the page
 *   AFFILIATE_UI_MUTATION=failnoretry  a press that failed offers no Try again
 *   AFFILIATE_UI_MUTATION=lensnofilter the header switcher narrows nothing
 *   AFFILIATE_UI_MUTATION=ovnoprog   Overview's sales read drops program_id, so the switcher cannot narrow it
 *   AFFILIATE_UI_MUTATION=applyskip    Send invite on an applicant mints a link without approving them
 *   AFFILIATE_UI_MUTATION=tagnolens    a row's program tag does not set the switcher
 *   AFFILIATE_UI_MUTATION=exportoneprog  Export claims only the program last picked
 *   AFFILIATE_UI_MUTATION=peoplescope People reads only the program picked
 *   AFFILIATE_UI_MUTATION=peopletwice somebody in two programs is two Discovery cards
 *   AFFILIATE_UI_MUTATION=pickershown a one-program workspace still shows the Program switcher
 *   AFFILIATE_UI_MUTATION=ctxprog     a People button works in the picked program, not its row's
 *   AFFILIATE_UI_MUTATION=draftownprog a drafted message is filed under the picked program
 *   AFFILIATE_UI_MUTATION=drafttemplate a drafted message uses the picked program's wording
 *   AFFILIATE_UI_MUTATION=supoffer    somebody on do not contact is offered to another program
 *   AFFILIATE_UI_MUTATION=afftwice    an affiliate in two programs is two cards
 *   AFFILIATE_UI_MUTATION=onerowstatus a person's row shows a program other than the one in the filter
 *   AFFILIATE_UI_MUTATION=moreall     More shows one program's buttons for somebody in several
 *   AFFILIATE_UI_MUTATION=previewlock the preview page leaves its buttons live
 *   AFFILIATE_UI_MUTATION=previewkey  a preview link is kept under the rep's own key
 *   AFFILIATE_UI_MUTATION=previewmatch a preview link draws on the rep page (or a rep link as a preview)
 *   AFFILIATE_UI_MUTATION=previewrenew an ended preview offers renewal
 *   AFFILIATE_UI_MUTATION=previewbrands a preview asks for the rep's other brands
 *   AFFILIATE_UI_MUTATION=previewhash View as rep sends the raw link to the database
 *   AFFILIATE_UI_MUTATION=supignored  the do-not-contact list is not checked when grouping people
 *   AFFILIATE_UI_MUTATION=supfailopen an unread do-not-contact list still offers people to other programs
 *   AFFILIATE_UI_MUTATION=suppaged    the do-not-contact list is one capped read
 *   AFFILIATE_UI_MUTATION=prospaged   People reads a capped prospect list instead of every page
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const R = createReporter('affiliate-studio');

const MUTATIONS = {
  plbulknone: ['/affiliates/studio.js', "    affs ? btn(`Pause ${num(affs)}`, 'pl-bulk-aff', { s: 'paused' }) : '',", ''],
  blockfailok: ['/affiliates/studio.js', "  if (failed) throw new Error(", "  if (false) throw new Error("],
  blockapplynone: ['/affiliates/studio.js', "    : applyBlocks('No rule is on, so nothing is held.", "    : (async (x) => x)('No rule is on, so nothing is held."],
  blockapplysays: ['/affiliates/studio.js', "  'block-apply': async () => ((S.d?.blocks || []).some((x) => x.active)", "  'block-apply': async () => (true"],
  blockbtnstate: ['/affiliates/studio.js', "btn(r.active ? 'Turn off' : 'Turn on', 'block-toggle'", "btn(r.active ? 'On' : 'Off', 'block-toggle'"],
  personnoedit: ['/affiliates/studio.js', "  if (r.prospect) return btn('Edit', 'prospect-edit', { id: r.prospect.id }, 'ghost');", ''],
  queuenewonly: ['/affiliates/studio.js', "    if (row.contact_email && !S.d.affiliates.some((a) => a.from_prospect_id === id)) {", "    if (row.contact_email && row.contact_email !== (x.contact_email || '').toLowerCase() && !S.d.affiliates.some((a) => a.from_prospect_id === id)) {"],
  heldsaysaved: ['/affiliates/studio.js', "    if (queued === 'held') return", "    if (false) return"],
  custchipscreen: ['/affiliates/studio.js', "  if (custChipOn()) { el.innerHTML = peopleList(rows, true); renderCustomers(); return; }", "  if (custChipOn()) { S.peopleClassic = true; S.peopleSub = 'customers'; renderPeople(); return; }"],
  emailsredrawall: ['/affiliates/studio.js', "  if (box && S.tab === 'program' && !S.creating) box.outerHTML = emailsCard(prog() || {});", "  if (S.tab === 'program') keepFields('programBody', () => renderProgram());"],
  custchipnocount: ['/affiliates/studio.js', "  if (chipN) chipN.textContent = c.kpi?.customers == null ? '—' : num(c.kpi.customers);", ''],
  peopletoolsall: ['/affiliates/studio.js', "${MANAGE ? btn('Add people', 'people-add') : ''}${btn('···', 'people-more'", "${btn('Affiliates and codes', 'people-classic', { k: 'affiliates' })}${MANAGE ? btn('Add people', 'people-add') : ''}${btn('···', 'people-more'"],
  copynocard: ['/affiliates/studio.js', "  if (!Array.isArray(S.d?.emailCopy) || !p?.id) return '';", "  return '';"],
  copyscopeone: ['/affiliates/studio.js', "    const pid = S.copyScope === 'all' ? null : p.id;\n    const row =", "    const pid = p.id;\n    const row ="],
  copystoresall: ['/affiliates/studio.js', "return x && x !== String(def ?? '').trim() ? x : null; };", "return x || null; };"],
  copytestaddr: ['/affiliates/studio.js', "draft: copyDraft(d), send: true });", "draft: copyDraft(d), send: true, to: me.email });"],
  sentdmnoemail: ['/affiliates/studio.js', '      if (sentDm && !open && !emailed && (await prospectContact', '      if (false && sentDm && !open && !emailed && (await prospectContact'],
  affemailjoined: ['/affiliates/studio.js', "const affEmailEditable = (a) => a.status === 'invited' && !a.terms_accepted_at;", 'const affEmailEditable = () => true;'],
  affeditlost: ['/affiliates/studio.js', "    await updateRows('affiliates', { ...row, changed_by: me.id }, { id });\n    S.editAffiliate = null;", '    S.editAffiliate = null;'],
  nextnoreturn: ['/affiliates/studio-next.html', "<script>location.replace('index.html' + location.search + location.hash);</script>", ''],
  plnosort: ['/affiliates/studio.js', '  const s = S.plSort; const f = s && PL_SORT[s.k];', '  const s = S.plSort; const f = null;'],
  plnoemail: ['/affiliates/studio.js', ' && (!S.plEmail || !!r.email)', ''],
  plnoplat: ['/affiliates/studio.js', '    && (!plat || plPlatform(r) === plat)', '    '],
  // ── Email current affiliates (20261214230000) ──
  amnopaypal: ['/affiliates/studio.js', "  return pay ? { email: pay, paypal: true } : { email: '', paypal: false };", "  return { email: '', paypal: false };"],
  ampaused: ['/affiliates/studio.js', "      if (a.status !== 'active' || S.amSel.has(a.id)) continue;", "      if (S.amSel.has(a.id)) continue;"],
  amunfilled: ['/affiliates/studio.js', "    go.push({ a, to: addr.email, subject: sub.out.trim(), body: bod.out });", "    go.push({ a, to: addr.email, subject: sub.out.trim(), body });"],
  amnorest: ['/affiliates/studio.js', "    const rest = !S.amRun && amPending.length ?", "    const rest = false ?"],
  amnoemail: ['/affiliates/studio.js', "${d.affMessages !== null ? btn(`Email ${num(S.affSel.size)}`, 'aff-email') : ''}", "${''}"],
  amconn: ['/affiliates/studio.js', "target: id, inputs: conn ? { connection_id: conn } : {} });", "target: id, inputs: {} });"],
  // Send the rest with two mailboxes falls back to the first one silently.
  amrestdefault: ['/affiliates/studio.js', "    const conn = many ? val('amRestFrom') : amFrom();", "    const conn = amFrom();"],
  // A failed batch leaves the earlier batches queued beside the retry's.
  amnocleanup: ['/affiliates/studio.js', "      try { must(await db.from('affiliate_messages').delete().eq('send_group', group).eq('state', 'queued').eq('company_entity_id', CO)); } catch { /* shown as Send the rest */ }\n", ""],
  // A second press queues the same people again while the first still waits.
  // With one mailbox left, Send the rest sends without saying from which.
  amrestunnamed: ['/affiliates/studio.js', "${restFrom ? '' : ` from ${amSoleLabel()}`}", ""],
  amdupqueue: ['/affiliates/studio.js', "    if (waiting) throw new Error(`${num(waiting)} from an earlier send are still waiting: send or discard them first.`);\n", ""],
  // An import's empty code cell shows nothing until something is typed.
  impfocuslist: ['/affiliates/studio.js', "  if (!el || (el.value || '').trim()) return;", "  if (!el || true) return;"],
  // A tab drawn before anything was read throws on the missing data.
  earlyrender: ['/affiliates/studio.js', '  if (S.d === undefined) return;\n', ''],
  // ── Access: a grant may name one program, a share may name creators ──
  // A grant that ignores the program picked puts the person over every one.
  grantall: ['/affiliates/studio.js', "    const forProgram = $('mgrProgram') ? (val('mgrProgram') || null) : null;", '    const forProgram = null;'],
  // A grant list that calls every grant company-wide hides who is scoped.
  grantlabel: ['/affiliates/studio.js', "  const covers = (r) => (r.program_id ? `${progLabel(r.program_id)} only` : 'All programs');", "  const covers = () => 'All programs';"],
  // Reading the grant list must survive the column not being there yet.
  mgrhard: ['/affiliates/studio.js', "  if (full.error) {\n"
    + "    scoped = false;\n"
    + "    rows = (await db.from('affiliate_program_managers').select('id, user_id, created_at').eq('company_entity_id', CO)).data || [];\n"
    + "  } else { rows = full.data || []; }",
    '  rows = full.data || [];'],
  // A share that says "Everyone" when creators are named misstates who sees it.
  whoeveryone: ['/affiliates/studio.js', "  const who = (rows) => rows.map(", "  const who = (rows) => [].map("],
  // A read that failed must not be saved over as "nobody named", which
  // would hand a narrowed share to the whole program.
  audsilent: ['/affiliates/studio.js', "      if (error) return error.code === '42P01' ? [] : null;", '      if (error) return [];'],
  audknown: ['/affiliates/studio.js', '  const audKnown = Array.isArray(d.audience);', '  const audKnown = true;'],
  // The dialog must open on what the share means now, not pre-tick everyone.
  whoprecheck: ['/affiliates/studio.js', "${on.has(x.id) ? ' checked' : ''}", " checked"],
  whoscope: ['/affiliates/studio.js', 'p_affiliates: want, p_scope: mine.map((x) => x.value)', 'p_affiliates: want'],
  personprog: ['/affiliates/studio.js', '    const canAdd = otherPrograms().filter((x) => !inIds.has(x.id));', '    const canAdd = otherPrograms();'],
  affpaged: ['/affiliates/studio.js', '  const [res, affRead] = await Promise.all([Promise.all(Object.values(q)), loadAffiliates(p)]);',
    '  const [res, affRead] = await Promise.all([Promise.all(Object.values(q)), Promise.resolve(null)]);'],
  // Somebody who left the program is not someone to share with.
  whoended: ['/affiliates/studio.js', "(x) => x.program_id === it.program_id && x.status !== 'ended'", '(x) => x.program_id === it.program_id'],
  listnophoto: ['/affiliates/studio.js', 'const listThumb = (person, photo) => `<span class="af-list-thumb">${photoAvatar(person, photo)}</span>`;', 'const listThumb = (person) => `<span class="af-list-thumb">${personAvatar(person)}</span>`;'],
  bulkunsent: ['/affiliates/studio.js', " else unsent.push({ name: x.display_name || x.handle || x.contact_email, out }); }", ' }'],
  addlinkhidden: ['/affiliates/studio.js', "sendInvite(row.id, email, 'mpOut')", 'sendInvite(row.id, email)'],
  // Autosave reads the form and the program when it fires, not when edited.
  storepickall: ['/affiliates/studio-core.js', 'row.shop_domains = on.length === f.shop_domains.length ? null : on;', 'row.shop_domains = null;'],
  // A store whose list HAS been read and holds no match must not fall back to
  // the company-wide list, which offers handles that store cannot use.
  storeunread: ['/affiliates/studio.js', "    return (seen.error || !seen.data || !seen.data.length) ? null : [];", '    return null;'],
  // Which code a rep's links apply: the one the brand named, else the one
  // added most recently. By start date, a replacement adopted today with an
  // earlier start loses to the code it replaced -- the 2026-12-17 fault.
  linkstarts: ['/affiliates/studio-core.js', "const rank = (c) => [c.is_link_code ? 0 : 1, String(c.created_at || ''), String(c.code || '')];",
    "const rank = (c) => [c.is_link_code ? 0 : 1, String(c.starts_on || ''), String(c.code || '')];"],
  // The media is taken out of flow so a percentage height resolves; laid out
  // in the grid cell instead, a tall photo stands outside its tile.
  tilefree: ['/affiliates/index.html', `    .af-studio .af-ctile-media > img, .af-studio .af-ctile-media > video {
      position: absolute; inset: 0; width: 100%; height: 100%;
      max-width: 100%; max-height: 100%; object-fit: cover;
    }
    /* And a hard ceiling in pixels on anything else that turns up in a row,
       since a percentage is only as good as the box it resolves against. */
    .af-studio .af-ctile img:not(.af-avatar-photo), .af-studio .af-ctile video {
      max-width: 72px; max-height: 54px;
    }`, ''],
  // A message sent by hand must be markable from the row it is on.
  draftsent: ['/affiliates/studio.js',
    "    return `<div class=\"af-rowacts\">${btn('Mark sent', 'draft-sent-now', { id: x.id }, 'primary')}${btn('Edit', 'draft-edit', { id: x.id })}</div>`;",
    "    return '';"],
  // Reaching out IS the approval. Without this step the message is written
  // and then sits in a state nothing sends, which is the queue we removed.
  reachapproves: ['/affiliates/studio.js',
    "    const approved = await approveDrafts(id);",
    '    const approved = 0;'],
  // One tap on a DM has to actually record the send, or the chore is back.
  dmtapsent: ['/affiliates/studio.js',
    "    const n = await markSentByHand([id]);\n    if (!n) return 'Copied, but it could not be marked sent. Mark it from the row.';",
    '    const n = 1;'],
  // A tap that was a mistake must be recoverable, and must clear the stamps
  // rather than leave a send on the record that did not happen.
  undostamps: ['/affiliates/studio.js',
    "    await updateRows('affiliate_outreach_drafts', { state: was, sent_marked_by: null, sent_marked_at: null, sent_evidence: null }, { id, state: 'sent' });",
    "    await updateRows('affiliate_outreach_drafts', { state: was }, { id, state: 'sent' });"],
  // A row the database refused to queue must stay on the list, or it is
  // invisible now that the drafts tab is gone.
  stuckhidden: ['/affiliates/studio.js',
    "  const waiting = byState(['draft', 'approved', 'exported']);",
    "  const waiting = byState(['approved', 'exported']);"],
  // Marking it sent without recording the approval leaves the row half-told.
  draftsentappr: ['/affiliates/studio.js', "        approved_by: x.approved_by || me.id,\n        approved_at: x.approved_at || stamp,", ''],
  // A hundred posts to review means a wall of tiles, not a column of rows.
  qgrid: ['/affiliates/studio.js', "    : queue('content', shareCap(list), row, acts, emptyText, { grid: true });",
    "    : queue('content', shareCap(list), row, acts, emptyText);"],
  // The creator's photo in no wrapper draws at whatever size they uploaded,
  // which is how it became the big image on the tile.
  ctilephoto: ['/affiliates/studio.js', '<div class="af-ctile-who">${listThumb({ name: a?.display_name, email: a?.contact_email }, affiliatePhotoUrl(a || {}))}<span class="af-ctile-name">',
    '<div class="af-ctile-who">${photoAvatar({ name: a?.display_name, email: a?.contact_email }, affiliatePhotoUrl(a || {}))}<span class="af-ctile-name">'],
  // Opening a post is the only way to see it whole; without it the wall is
  // a wall of thumbnails and nothing can be judged.
  ctileopen: ['/affiliates/studio.js', "  'content-open': ({ id }) => { S.contentOpen = id; render(); return null; },", ''],
  // A decision taken on the opened post must be about that post.
  // The dialog offers what the server will do to a post in THIS state.
  poststate: ['/affiliates/studio.js', "  const live = ['submitted', 'approved'].includes(x.state);", '  const live = true;'],
  postbulk: ['/affiliates/studio.js', "    ...(canUse && !['paid', 'no'].includes(want) ? [[payLabel, 'q-content-use', 'primary', { confirm: bonus > 0 }]] : []),", "    ...(canUse && want !== 'paid' ? [[payLabel, 'q-content-use', 'primary', { confirm: bonus > 0 }]] : []),"],
  ctileone: ['/affiliates/studio.js', 'const act = (lbl, k, kind, opts) => btn(lbl, \'content-decide\', { id: x.id, k }, kind, opts);',
    "const act = (lbl, k, kind, opts) => btn(lbl, 'content-decide', { id: (S.d.content || []).map((y) => y.id).join(','), k }, kind, opts);"],
  // The content view (20261125230000).
  offermoney: ['/affiliates/studio.js', 'canOffer: MANAGE && MONEY && live,', 'canOffer: MANAGE && live,'],
  postzero: ['/affiliates/studio.js', "  const parts = [st.views !== null ? `${compactCount(st.views)} views` : '',", "  const parts = [`${compactCount(st.views || 0)} views`,"],
  statsevery: ['/affiliates/studio.js', 'postNeedsStats(x) && !S.contentStatsAsked.has(x.id)', 'postNeedsStats(x)'],
  statsall: ['/affiliates/studio.js', "{ action: 'content_stats', ids: want.slice(i, i + STATS_BATCH) }", "{ action: 'content_stats' }"],
  stats50: ['/affiliates/studio.js', 'for (let i = 0; i < want.length; i += STATS_BATCH)', 'for (let i = 0; i < 1; i += STATS_BATCH)'],
  askworkflow: ['/affiliates/studio.js', "body: JSON.stringify({ history, workflow: 'affiliate_studio',", 'body: JSON.stringify({ history,'],
  askanyid: ['/affiliates/studio.js', "    const p = d.prospectById?.[x.id]; if (!p) return null;", "    const p = d.prospectById?.[x.id] || { id: x.id, status: 'new', display_name: 'Unknown' };"],
  // A file the browser cannot play must say so, not sit there as a blank box.
  vidblank: ['/affiliates/studio.js', "  if (!t?.classList?.contains('af-content-media')) return;", '  return;'],
  // The picture has to survive the two lists disagreeing about the handle.
  picnotitle: ['/affiliates/studio.js', '  const bare = out.filter((x) => !x.image_url && x.product_title);\n  if (!bare.length) return out;', '  return out;'],
  // A chip swap rebuilds the body, so it must carry what is typed with it.
  // Your Customers (20261124030000).
  custeager: ['/affiliates/studio.js',
    "  if ((S.peopleSub === 'customers' || custChipOn()) && !c.loaded && !c.loading) queueMicrotask(() => loadCustomers());",
    '  if (!c.loaded && !c.loading) queueMicrotask(() => loadCustomers());'],
  custgate: ['/affiliates/studio.js',
    "    if (spec.consentIsNull) q = q.is('email_consent_state', null);\n    else if (spec.consentState) q = q.eq('email_consent_state', spec.consentState);",
    "    q = q.eq('email_consent_state', spec.consentState || 'subscribed');"],
  custsuppick: ['/affiliates/studio.js',
    "  const pickable = (x) => MANAGE && !!customerContactPath(x, c.social[x.customer_key], S.d?.suppressions || []);",
    '  const pickable = (x) => MANAGE && !!x.email_lc;'],
  // Blake 2026-11-24: everyone found is listed, and the consent tag picks the
  // path -- an unsubscribed customer gets a DM draft, never an email one.
  unsubemail: ['/affiliates/studio.js',
    "channel: path.channel,\n            recipient_email: path.email, recipient_handle: path.handle,",
    "channel: 'email',\n            recipient_email: x.email_lc, recipient_handle: null,"],
  consentsnap: ['/affiliates/studio.js', "      .map((x) => ({ ...x, email_consent_state: nowConsent.get(x.customer_key) }));", '      ;'],
  poolcopyall: ['/affiliates/studio.js', "  const row = assignedProspectRow(x, p.id, status);", "  const { id: _drop, ...rest } = x; const row = { ...rest, program_id: p.id, status };"],
  // People sit above programs (Blake 2026-11-24).
  findbuttons: ['/affiliates/studio.js', "  .replace(/<(button|select)\\b[\\s\\S]*?<\\/\\1>/gi, ' ')\n", ''],
  findhits: ['/affiliates/studio.js', "findEmpty('Nothing waiting here.');\n  renderFindHits();", "findEmpty('Nothing waiting here.');"],
  findlist: ['/affiliates/studio.js', "  if (findWords().length) rows = rows.filter((r) => textHits(plainText(renderRow(r))));\n", ''],
  dsortnone: ['/affiliates/studio.js', '  if (ds && SORT[ds.k]) {', '  if (false) {'],
  dfiltnone: ['/affiliates/studio.js', "    && (!F.email || !!emailOf(g))\n", '\n'],
  moneyprog: ['/affiliates/studio.js', "const COMPANY_TABS = new Set(['home', 'people', 'payouts',", "const COMPANY_TABS = new Set(['home', 'people',"],
  exportoneprog: ['/affiliates/studio.js', '    const jobs = companyMulti()\n', '    const jobs = false\n'],
  peoplescope: ['/affiliates/studio.js', "  const company = companyScope();\n  if (!company && isAll()) return loadAllData(gen);", "  const company = false;\n  if (isAll()) return loadAllData(gen);"],
  peopletwice: ['/affiliates/studio.js', "  const allPeople = dropClosedRows(groupPeople(d.prospects, d.suppressions), S.programs.filter((y) => y.status === 'closed').map((y) => y.id));", '  const allPeople = d.prospects.map((x) => ({ key: x.id, x, rows: [x], programIds: [x.program_id], suppressed: x.status === \'suppressed\' }));'],
  // The short code's chip goes back to plain text; the one-press button is never drawn.
  // The result banner goes back to sitting at the top of the page, out of view under a long list.
  statusscrolls: ['/affiliates/index.html', '    #status.bcn-status { position: fixed;', '    #status.bcn-status { position: static;'],
  shortchipplain: ['/affiliates/studio.js', "(MANAGE && c.status === 'active' && codeStoreTag(c)\n", "(false\n"],
  fillallnone: ['/affiliates/studio.js', "${MANAGE && shortCodes.length ? btn(", "${false ? btn("],
  brandnotcounted: ['/affiliates/studio.js', " && !byShop[d]?.brand_discount_id);", ");"],
  pickershown: ['/affiliates/index.html', '    .af-progsel[hidden] { display: none; }\n', ''],
  ctxprog: ['/affiliates/studio.js', '    if (pg && pg !== S.programId) { S.programId = pg;', '    if (false) { S.programId = pg;'],
  draftownprog: ['/affiliates/studio.js', "      company_entity_id: CO, program_id: x.program_id, prospect_id: id, channel: path.channel,", "      company_entity_id: CO, program_id: S.programId, prospect_id: id, channel: path.channel,"],
  drafttemplate: ['/affiliates/studio.js', '  const p = progOf(x) || prog();\n  return x?.source', '  const p = prog();\n  return x?.source'],
  supoffer: ['/affiliates/studio.js', "  const actions = (g) => (g.suppressed ? '' : rowActions(shownRow(g), g));", '  const actions = (g) => rowActions(shownRow(g), g);'],
  supignored: ['/affiliates/studio.js', '  const allPeople = dropClosedRows(groupPeople(d.prospects, d.suppressions), ', '  const allPeople = dropClosedRows(groupPeople(d.prospects), '],
  supfailopen: ['/affiliates/studio.js', '  d.supUnknown = !supRead;', '  d.supUnknown = false;'],
  suppaged: ['/affiliates/studio.js', "      const { data, error } = await db.from('affiliate_suppressions').select('*').eq('company_entity_id', CO)\n        .order('created_at', { ascending: false }).order('id', { ascending: true })\n        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);", "      const { data, error } = await db.from('affiliate_suppressions').select('*').eq('company_entity_id', CO)\n        .order('created_at', { ascending: false }).order('id', { ascending: true });"],
  prospaged: ['/affiliates/studio.js', ".order('collected_at', { ascending: false }).order('id', { ascending: true })\n        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);", ".order('collected_at', { ascending: false }).limit(2000);"],
  afftwice: ['/affiliates/studio.js', "(multiProg ? itemList(shownP, personCard, affEmpty, 'grid') : itemList(affShown, affiliateRow, affEmpty, 'grid'))", "itemList(affShown, affiliateRow, affEmpty, 'grid')"],
  unsubhidden: ['/affiliates/studio.js', "const HUNT_NEVER = ['redacted'];", "const HUNT_NEVER = ['unsubscribed', 'redacted'];"],
  // Source is what picks the template, on every path that writes a draft.
  custcreatorpitch: ['/affiliates/studio.js',
    "  return x?.source === 'customer'\n    ? { tpl: customerOutreachTemplate(p)",
    "  return false\n    ? { tpl: customerOutreachTemplate(p)"],
  // Redrafting a mixed queue must read each draft's own source.
  custmixedredraft: ['/affiliates/studio.js',
    '      const { tpl, vars } = draftFor(S.d.prospectById[x.prospect_id]);',
    '      const { tpl, vars } = { tpl: outreachTemplate(prog()), vars: outreachVars(S.d.prospectById[x.prospect_id]) };'],
  // A read that has been superseded must not land on the newer one's view.
  custstale: ['/affiliates/studio.js',
    "    if (!mine()) return;\n    c.rows = data || [];",
    '    c.rows = data || [];'],
  // The database's duplicate refusal is adopted, not reported as a failure.
  custdupeadopt: ['/affiliates/studio.js',
    "            if (e?.code !== '23505') throw e;\n            id = must(await db.from('affiliate_prospects').select('id')",
    "            throw e;\n            id = must(await db.from('affiliate_prospects').select('id')"],
  // Find their social accounts (20261124170000).
  scanjoinbtn: ['/affiliates/studio.js', "{ disabled: running })", "{ disabled: false })"],
  scannopoll: ['/affiliates/studio.js', "  if (c.scan?.status !== 'running' || (S.peopleSub !== 'customers' && !custChipOn())) return;", '  return;'],
  scanfilters: ['/affiliates/studio.js', "filters: { sort: spec.sort, minOrders: spec.minOrders, consent: spec.consent, from: spec.from, to: c.to || null },", 'filters: {},'],
  // The scan is the company's: a program filter on its reads hides finds
  // when the person switches program, and a program in the press makes it
  // one program's again.
  scanprogram: ['/affiliates/studio.js', "    db.from('affiliate_customer_scans').select(SCAN_COLS).eq('company_entity_id', CO)\n", "    db.from('affiliate_customer_scans').select(SCAN_COLS).eq('company_entity_id', CO).eq('program_id', S.programId)\n"],
  socialprogram: ['/affiliates/studio.js', "db.from('affiliate_customer_social').select(socialCols()).eq('company_entity_id', CO).in('customer_key', keys)", "db.from('affiliate_customer_social').select(socialCols()).eq('company_entity_id', CO).eq('program_id', S.programId).in('customer_key', keys)"],
  hiddenpage: ['/affiliates/studio.js', "    if (!page || page.length < 1000) break;\n    after = page[page.length - 1].id;", '    break;'],
  termsnotsent: ['/affiliates/studio.js', "      ...(c.scanTerms === null ? {} : { terms: c.scanTerms }),", ''],
  pressprogram: ['/affiliates/studio.js', "      action: 'customer_scan', finds: c.scanCount,", "      action: 'customer_scan', program_id: S.programId, finds: c.scanCount,"],
  foundbaronly: ['/affiliates/studio.js', ".eq('company_entity_id', CO).in('status', ['found', 'below', 'no_count'])", ".eq('company_entity_id', CO).eq('status', 'found')"],
  huntall: ['/affiliates/studio.js', "  q = q.in('status', HUNT_TIERS[t]);", "  q = q.in('status', [...HUNT_TIERS.top, ...HUNT_TIERS.more]);"],
  // Likely is the score's call: a name-only find over the bar must not sit
  // with the Likely ones.
  huntnoscore: ['/affiliates/studio.js', "  if (t === 'top') return q.gte('match_score', LIKELY_SCORE);", "  if (t === 'top') return q;"],
  huntoptout: ['/affiliates/studio.js', "      .or(`email_consent_state.is.null,email_consent_state.not.in.(${HUNT_NEVER.join(',')})`);\n    if (p.error) throw p.error;", "      ;\n    if (p.error) throw p.error;"],
  huntnolive: ['/affiliates/studio.js', "  const live = running\n    ? `<div class=\"af-hunt-live\"", "  const live = false\n    ? `<div class=\"af-hunt-live\""],
  huntrecent: ['/affiliates/studio.js', "  if (sc?.status === 'running') {\n    const r = await", "  if (false) {\n    const r = await"],
  huntlanding: ['/affiliates/studio.js', "  view: 'hunt', huntTier: 'top', hunt: null,", "  view: 'all', huntTier: 'top', hunt: null,"],
  // Statuses in place (Blake 2026-12-16).
  discnotkept: ['/affiliates/studio.js', "(inGroup(g, filter) || keptHere(g))", "inGroup(g, filter)"],
  custnotkept: ['/affiliates/studio.js', "    if (here.has(k)) continue;\n    const row = fresh.get(k);", "    continue;\n    const row = fresh.get(k);"],
  custnoundo: ['/affiliates/studio.js', "MANAGE && kept.undo ? btn('Undo'", "false ? btn('Undo'"],
  keptstalelabel: ['/affiliates/studio.js', "    if (!c.social[k] || (e.holds && !e.holds(c.social[k]))) { c.kept.delete(k); continue; }", "    if (!c.social[k]) { c.kept.delete(k); continue; }"],
  reacharchive: ['/affiliates/studio.js', "      if (checkStage && huntStage(social) === 'Archive') { skippedArchive += 1; continue; }", "      if (false) { skippedArchive += 1; continue; }"],
  keptredacted: ['/affiliates/studio.js', "      .in('customer_key', keptSocial.map((r) => r.customer_key))\n      .or(`email_consent_state.is.null,email_consent_state.not.in.(${HUNT_NEVER.join(',')})`);", "      .in('customer_key', keptSocial.map((r) => r.customer_key));"],
  custallnarrow: ['/affiliates/studio.js', "if (t === 'all') return q.in('status', ['found', 'below', 'no_count', 'rejected']);", "if (t === 'all') return q.in('status', ['found']);"],
  nothemrpc: ['/affiliates/studio.js', "    must(await db.rpc('affiliate_customer_social_reject', { p_id: id }));\n", ''],
  tierpill: ['/affiliates/studio.js', "bcn-pill--${v.trust === 'likely' ? 'pos' : 'warn'} af-score-pill\" title=\"${esc(v.tip || v.why || '')}\">${esc(v.pill)}", "bcn-pill--pos af-score-pill\" title=\"\">Likely"],
  socialevidence: ['/affiliates/studio.js', "customerProspectRow({ customer: x, social: social || null })", 'customerProspectRow({ customer: x })'],
  // A prospect whose message never landed is finished on a retry.
  custnoresume: ['/affiliates/studio.js',
    "          const has = drafted.has(id) || (must(await db.from('affiliate_outreach_drafts').select('id')",
    "          const has = true || (must(await db.from('affiliate_outreach_drafts').select('id')"],
  chipwipe: ['/affiliates/studio.js', "    if ($('tplBody')) S.tplDraft = { subject: val('tplSubject'), body: $('tplBody').value };\n"
    + "    if ($('custTplBody')) S.custTplDraft = { subject: val('custTplSubject'), body: $('custTplBody').value };\n"
    + "    S.commsTab = k;\n    if (fromMenu) render(); else keepFields('outreachBody', render);",
    '    S.commsTab = k;\n    renderOutreach();'],
  // Drafts and archived products have no public page, so a share of one is a
  // dead link.
  storedrafts: ['/affiliates/studio.js', "    .or('shopify_status.eq.active,shopify_status.is.null')\n", ''],
  autonothrottle: ['/affiliates/studio.js', "if (!MANAGE || !id || autoRefreshing === id || !autoRefreshDue(id)) return;", "if (!MANAGE || !id || autoRefreshing === id) return;"],
  paidsilent: ['/affiliates/studio.js', 'return `Recorded as paid.${await tellPayout(id)}`;', "return 'Recorded as paid.';"],
  refreshwipes: ['/affiliates/studio.js', "S.tab !== 'program' && !formDirty();", "S.tab !== 'program';"],
  norecheck: ['/affiliates/studio.js', '      if (quiet()) render();', '      render();'],
  nocatchup: ['/affiliates/studio.js', '  announcePaidPayouts();\n', '\n'],
  savelate: ['/affiliates/studio.js', 'pendingSave = { id: S.programId, row: programRowFromForm() };', 'pendingSave = { get id() { return S.programId; }, get row() { return programRowFromForm(); } };'],
  nullzero: ['/affiliates/studio-core.js', "if (minor === null || minor === undefined || minor === '' || !Number.isFinite(Number(minor))) return '—';", 'if (minor === undefined) return \'—\'; minor = Number(minor) || 0;'],
  termshtml: ['/affiliates/public.js', 'return paras.length ? paras.map((p) => `<p>${esc(p).replace(/\\n/g, \'<br>\')}</p>`).join(\'\')', 'return paras.length ? paras.map((p) => `<p>${p}</p>`).join(\'\')'],
  tokenurl: ['/affiliates/public.js', "if (url.searchParams.has('t')) { url.searchParams.delete('t'); history.replaceState(null, '', url.pathname + url.search); }", ''],
  membergate: ['/affiliates/studio.js', 'const MANAGE = canManage === true;', 'const MANAGE = true;'],
  exportlocal: ['/affiliates/studio.js', 'const csv = toCsv(PAYOUT_HEADER, payoutRows(r.payouts || [], affById));', "const csv = toCsv(PAYOUT_HEADER, payoutRows(S.d.payouts.filter((x) => x.status === 'approved'), S.d.affById));"],
  exportctx: ['/affiliates/studio.js', 'download(`payouts-${slug}-${today()}.csv`, csv);', 'download(`payouts-${prog().slug}-${today()}.csv`, csv);'],
  badgenone: ['/affiliates/studio-core.js', "  if (!['possible', 'likely', 'confirmed'].includes(st)) return null;", '  if (false) return null;'],
  feedhtml: ['/affiliates/portal.html', '<div class="af-cal-title">${esc(i.title)}</div>', '<div class="af-cal-title">${i.title}</div>'],
  calpast: ['/affiliates/portal.html', "    .filter((i) => !today || day(i.event_on) >= today)\n", ''],
  logoignored: ['/affiliates/public.js', "if (typeof logo === 'string' && LOGO_RE.test(logo)) {", 'if (false) {'],
  logoanyurl: ['/affiliates/public.js', "if (typeof logo === 'string' && LOGO_RE.test(logo)) {", "if (typeof logo === 'string' && logo) {"],
  adnoimage: ['/affiliates/studio.js', 'if (x.image_path) x.image_url = await publishAdImage(x.image_path);', ''],
  autocodeold: ['/affiliates/studio.js', "const hasAutoCode = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'default_discount_percent'));", 'const hasAutoCode = () => true;'],
  todocodes: ['/affiliates/studio.js', '  add(pending, `', '  add(0, `'],
  photonone: ['/affiliates/studio.js', 'prospectPhotoUrl(x.evidence)', 'null'],
  photoaff: ['/affiliates/studio.js', 'd.prospectById[a.from_prospect_id]?.evidence', 'null'],
  photobroken: ['/affiliates/studio.js', "if (t?.classList?.contains('af-avatar-photo')) { ev.target.remove(); return; }", ''],
  photopng: ['/affiliates/portal.html', "c.toDataURL('image/jpeg', 0.85)", "c.toDataURL('image/png')"],
  photostuck: ['/affiliates/portal.html', "try { showPhoto(await call('photo', { token, remove: true }));", "try { await call('photo', { token, remove: true });"],
  affownphoto: ['/affiliates/studio.js', 'affiliatePhotoUrl(a, d.prospectById[a.from_prospect_id]?.evidence)', 'prospectPhotoUrl(d.prospectById[a.from_prospect_id]?.evidence)'],
  sillodraft: ['/affiliates/studio.js', '    : { tpl: outreachTemplate(p), vars: outreachVars(x, p) };', '    : { tpl: outreachTemplate({}), vars: outreachVars(x, p) };'],
  todomoney: ['/affiliates/studio.js', '  add(MONEY && toApprove,', '  add(toApprove,'],
  codestate: ['/affiliates/portal.html', '${codeState(c, t.today)}', '${codeState(c, new Date().toISOString().slice(0, 10))}'],
  resumenomake: ['/affiliates/studio.js', "${waiting.length ? await makeInShopify(waiting) : ''}", "${''}"],
  // Pausing an affiliate leaves their code live at checkout; and the bulk bar
  // writes over someone who is already in the state asked for.
  pausenocode: ['/affiliates/studio.js', "  if (s === 'paused') return `${who} paused. ${await setCodesActive(live, false)}`.trim();", "  if (s === 'paused') return `${who} paused.`;"],
  bulkanystatus: ['/affiliates/studio.js', "S.affSel.has(a.id) && a.status === from", 'S.affSel.has(a.id)'],
  // Scheduling a pause for a later day (20261203000000): the days are not
  // written; a day already gone is accepted; a window that ends before it
  // begins is accepted; a schedule nobody can see on the row; and days that
  // never reach Shopify.
  schednodates: ['/affiliates/studio.js', "  await updateRows('affiliates', { ...patch, changed_by: me.id }, { id: ids });", "  await updateRows('affiliates', { changed_by: me.id }, { id: ids });"],
  schedpastday: ['/affiliates/studio.js', "    if (pause && pause < t) throw new Error('Pick today or a later day to pause on.');", ''],
  schedbackwards: ['/affiliates/studio.js', "    if (pause && resume && resume <= pause) throw new Error('The resume day has to be after the pause day.');", ''],
  schedhidden: ['/affiliates/studio.js', '  const sched = affSchedLine(a);', "  const sched = '';"],
  // The days are saved but never written into Shopify, so the day is only as
  // punctual as the run that applies it -- what Blake asked about on 2026-12-03.
  schednoarm: ['/affiliates/studio.js', '  const { why, failed } = await armSchedules(ids);', "  const { why, failed } = { why: '', failed: [] };"],
  // A change the store would not take is reported as done anyway, and the old
  // schedule -- still armed in Shopify -- is left with nothing pointing at it.
  // The days go back in SILO but the store is never asked for them again, so
  // a half-done arming leaves a code disagreeing with the day SILO holds.
  schednorearm: ['/affiliates/studio.js', '  const again = await armSchedules(back.map((x) => x.id));', "  const again = { why: '', failed: [] };"],
  schednorollback: ['/affiliates/studio.js', '  const back = prev.filter((x) => failed.includes(x.id) && (x.pause_on || x.resume_on));', '  const back = [];'],
  makeall: ['/affiliates/studio.js', "makeInShopify(id ? [id] : S.d.codes.filter((c) => c.status === 'pending').map((c) => c.id))", 'makeInShopify(id ? [id] : S.d.codes.map((c) => c.id))'],
  pendingactive: ['/affiliates/studio.js', "...(ai ? { status: 'pending', discount_percent: pct } : {})", '...{}'],
  silentswitch: ['/affiliates/portal.html', '  if (!brands.length) {', '  if (false) {'],
  codeblame: ['/affiliates/portal.html', '      : `<span class="af-sub">${feed?.code', '      : `<span class="af-sub">${false'],
  periodtotal: ['/affiliates/studio.js', 'const t = d.periodTotals.filter((r) => r.period_id === x.id);', "const t = [{ currency: 'USD', amount_cents: d.ledger.filter((l) => l.period_id === x.id).reduce((a, l) => a + Number(l.amount_cents), 0) }];"],
  // The PayPal rail (20261113040000).
  connflag: ['/affiliates/studio.js', '  return Boolean(conn && conn.is_active !== false && conn.credentials_set);', '  return Boolean(conn && conn.connected);'],
  // Claims and the order list (20261113070000).
  seednopathui: ['/affiliates/portal.html', "  if (i.seedable === false) return '';\n", ''],
  seedstick: ['/affiliates/portal.html', "    document.querySelectorAll('[data-seed]').forEach((x) => { if (seedFor(x.dataset.seed)) x.outerHTML = seedBtn({ kind: 'product', id: x.dataset.seed }); });\n", ''],
  seedqall: ['/affiliates/studio.js', "    const ids = (S.d.seeds || []).filter((x) => x.state === 'requested' && inLens(x)).map((x) => x.id);", "    const ids = (S.d.seeds || []).map((x) => x.id);"],
  blocksalwayson: ['/affiliates/studio.js', "touch: 'last', active: false, created_by: me.id }));", "touch: 'last', active: true, created_by: me.id }));"],
  blocksnoapply: ['/affiliates/studio.js', "    const a = await db.rpc('affiliate_accrue_commissions', { p_program: id, p_from: from, p_to: to });\n    if (a.error) failed += 1;\n", ''],
  blockspaidlabel: ['/affiliates/studio-core.js', "  if (row?.blocked_rule_id && b?.earns) return { label: 'Approved before this rule', earns: true };\n", ''],
  blocksloudfail: ['/affiliates/studio.js', "    if (r.error && keys[i] === 'blocks') { d.blocks = null; return; }\n", ''],
  suggestalwayson: ['/affiliates/studio-core.js', "  active: false,\n});", "  active: true,\n});"],
  suggestnowhy: ['/affiliates/studio-core.js', "  if (r.includes('affiliate_code_lift')) {", "  if (false) {"],
  suggestloudfail: ['/affiliates/studio.js', "    if (r.error && keys[i] === 'blockSuggest') { d.blockSuggest = []; return; }\n", ''],
  seedloudfail: ['/affiliates/studio.js', "    if (r.error && keys[i] === 'seeds') { d.seeds = null; return; }\n", ''],
  claimany: ['/affiliates/portal.html', '    const item = (FEED?.items || []).find((x) => x.id === id);', '    const item = (FEED?.items || [])[0];'],
  launchpushui: ['/affiliates/portal.html', "${copyBtn(i.link, 'Copy my link', 'ghost')}</div></div>`;", "${copyBtn(i.link, 'Copy my link', 'ghost')}</div>${(i.push || []).map((p) => esc(p.title)).join(', ')}</div>`;"],
  ordersshut: ['/affiliates/portal.html', "${ORD.open.has(o.order_id) ? ' open' : ''}", ''],
  // The raw Shopify id, shown to the rep as it is stored.
  ordersgid: ['/affiliates/portal.html', '${esc(orderLabel(o))}', '${esc(o.order_number || o.order_id)}'],
  orderpending: ['/affiliates/portal.html', "      : o.payable_from && String(o.payable_from).slice(0, 10) > today ? `pending · refund window ends ${day(o.payable_from)}`\n", ''],
  ordersrestart: ['/affiliates/portal.html', "    const r = await call('orders', { token, limit: ORDERS_PAGE, offset: ORD.rows.length });", "    const r = await call('orders', { token, limit: ORDERS_PAGE, offset: 0 });"],
  nostalereload: ['/affiliates/studio.js', "    if (RELOAD_AFTER_FAILURE.has(b.dataset.act)) {", '    if (false) {'],
  sendwhileopen: ['/affiliates/studio.js', "  const blocked = open && (attemptEnv === 'live' || attemptEnv === connEnv);", '  const blocked = false;'],
  // The page must block on the same states the claim does -- dropping `paid`
  // is how Test send was offered on a payout already paid (first sandbox run).
  paidblocks: ['/affiliates/studio.js', "const BLOCKS_A_SEND = ['unknown', 'sent', 'unclaimed', 'paid'];", "const BLOCKS_A_SEND = ['unknown', 'sent', 'unclaimed'];"],
  // ...and on the same environment rule: a sandbox test must not stand in the
  // way of the real payment (review cycle 2, finding 3).
  envblock: ['/affiliates/studio.js', "  const blocked = open && (attemptEnv === 'live' || attemptEnv === connEnv);", '  const blocked = open;'],
  sandboxlabel: ['/affiliates/studio.js', "    test: connEnv !== 'live',", '    test: false,'],
  // Send all approved must send only what a row would send one at a time.
  sendallskips: ['/affiliates/studio.js', '    .filter((x) => sendState(x).sendable);', '    .filter(() => true);'],
  // One check per page load. Without the flag, every render calls PayPal.
  autocheck: ['/affiliates/studio.js', '  if (ppAutoChecked) return;', '  if (false) return;'],
  // Each check names its payout: the untargeted refresh reads only the oldest
  // 50 open attempts, so a newer one can starve behind them (review cycle 1).
  // Ending an affiliate leaves their code working in Shopify (audit 2026-11-18).
  moneyshown: ['/affiliates/studio.js', 'const SEES_MONEY = MANAGE || MONEY;', 'const SEES_MONEY = true;'],
  endcut: ['/affiliates/studio.js', "    for (const part of chunk(ids, 25)) results", "    for (const part of [ids.slice(0, 25)]) results"],
  endmissingok: ['/affiliates/studio.js', "  for (const id of ids) if (!answered.has(id)) results.push(", "  for (const id of []) if (!answered.has(id)) results.push("],
  exportall: ['/affiliates/studio.js', "!isDm(x) && (only ? only.includes(x.id) : inLens(x))).slice(0, 200);", "!isDm(x)).slice(0, 200);"],
  // The only way back to a file for messages already marked exported.
  batchstuck: ['/affiliates/studio.js', "      const stuck = !b.fingerprint && d.drafts.some((x) => x.batch_id === b.id && x.state === 'exported');", '      const stuck = false;'],
  exportstale: ['/affiliates/studio.js', "    const m = done.length ? await A['outreach-export']({ only: done }) : 'Nothing was exported.';", "    for (const x of S.d.drafts) if (email.includes(x.id)) x.state = 'approved';\n    const m = await A['outreach-export']({ only: email });"],
  applystale: ['/affiliates/studio.js', "    if (ctl) ctl.innerHTML = applyLinkCtl({ ...fresh, ...row });", ''],
  setupnext: ['/affiliates/studio.js', "${!x.done && i === next ? x.go : ''}", "${!x.done ? x.go : ''}"],
  rowresend: ['/affiliates/studio.js', "if (invite) return { sub: `${affPath(a)} · waiting on ${repName(a)} · sent ${fmtDate(invite.created_at)}`, from };", "if (invite) return { sub: `${affPath(a)} · waiting on ${repName(a)} · sent ${fmtDate(invite.created_at)}`, from, act: canInvite ? btn('Resend', 'invite-send', { id: from.id }, 'primary') : '' };"],
  tileresend: ['/affiliates/studio.js', "${inMenu ? `${fixEmail}${canInvite ? btn('Resend', 'invite-send', { id: from.id }) : ''}` : ''}`", "${fixEmail}${canInvite ? btn('Resend', 'invite-send', { id: from.id }) : ''}`"],
  appliedinvited: ['/affiliates/studio.js', "const affApplied = (a) => S.d.prospectById[a.from_prospect_id]?.source === 'applied';", "const affApplied = (a) => S.d.prospectById[a.from_prospect_id]?.source === 'nobody';"],
  stepnoresend: ['/affiliates/studio.js', "${fixEmail}${canInvite ? btn('Resend', 'invite-send', { id: from.id }) : ''}`\n      : invite ?", "${fixEmail}`\n      : invite ?"],
  fixemailaff: ['/affiliates/studio.js', "      if (aff) fixed = (await updateRows('affiliates', { contact_email: row.contact_email, changed_by: me.id }, { id: aff.id })).length > 0;", ''],
  endnoshopify: ['/affiliates/studio.js', "    if (s === 'terminated') {", '    if (false) {'],
  // A retry after a half-done ending must still reach Shopify.
  endretry: ['/affiliates/studio.js', "      const owed = codes.filter((c) => !c.shopify_ended_at\n        && (c.status === 'active' || (c.status === 'retired' && (c.shopify_discount_id || c.source === 'manual'))));", "      const owed = live.filter((c) => c.status === 'active');"],
  untargeted: ['/affiliates/studio.js', "await invoke('affiliate-payouts', { action: 'refresh', payout_id: id });", "await invoke('affiliate-payouts', { action: 'refresh' });"],
  checkfirst: ['/affiliates/studio.js', '    .sort((x, y) => OPEN_RANK[x.state] - OPEN_RANK[y.state])\n', ''],
  checkotherenv: ['/affiliates/studio.js', "    .filter((sn) => (sn.environment === 'live' ? 'live' : 'sandbox') === connEnv)", '    .filter(() => true)'],
  // The worklist is its own query of open attempts, not the newest-200
  // history the rows are drawn from (review cycle 2).
  checkfromcache: ['/affiliates/studio.js', "    const page = must(await q.order('id', { ascending: false }).limit(OPEN_PAGE)) || [];", '    const page = Object.values(S.d.sendByPayout).filter((sn) => sn.state in OPEN_RANK);'],
  // Paged by keyset, not offset: the open set shrinks while it is read, and
  // an offset then skips the row that slid into the gap (review of #1274).
  offsetpage: ['/affiliates/studio.js', "    if (after) q = q.lt('id', after);", '    if (after) q = q.range(rows.length, rows.length + OPEN_PAGE - 1);'],
  sendnoaddress: ['/affiliates/studio.js', "      else if (!st.email) b.push('<span class=\"af-muted\">No PayPal address from them yet</span>');", '      else if (false) b.push(\'\');'],
  // The pinched Home (Blake, 2026-11-13).
  qcodesall: ['/affiliates/studio.js', "    const todo = S.d.affiliates.filter((a) => a.status === 'active' && !coded.has(a.id));", "    const todo = S.d.affiliates.filter((a) => a.status === 'active');"],
  // The duplicate warning on a hand-typed adjustment (20261201).
  adjdupe: ['/affiliates/studio.js', '    if (dupe && S.adjDupeOk !== sig) {', '    if (false) {'],
  qpayanycur: ['/affiliates/studio.js', "    const owed = (S.d.balances || []).filter((x) => x.currency === p.currency && Number(x.unclaimed_cents) > 0);", '    const owed = (S.d.balances || []).filter((x) => Number(x.unclaimed_cents) > 0);'],
  autopaymoney: ['/affiliates/studio.js', "  const live = MANAGE && MONEY && rail && !dis;", "  const live = MANAGE && rail && !dis;"],
  // Queues and content (20261117050000).
  qpickall: ['/affiliates/studio.js', "    const ids = picked('msgs'); if (!ids.length) return 'Tick at least one.';\n    const rows", "    const ids = S.d.drafts.filter((x) => x.state === 'draft').map((x) => x.id);\n    const rows"],
  contentmoney: ['/affiliates/studio.js', '  const canUse = MANAGE && (!bonus || MONEY);', '  const canUse = MANAGE;'],
  dmexport: ['/affiliates/studio.js', "  const picks = S.d.drafts.filter((x) => x.state === 'approved' && !isDm(x) && (only ? only.includes(x.id) : inLens(x))).slice(0, 200);", "  const picks = S.d.drafts.filter((x) => x.state === 'approved' && (!only || only.includes(x.id))).slice(0, 200);"],
  nocontacted: ['/affiliates/studio.js', "  if (['new', 'qualified', 'approved'].includes(x.status) && !live.has(x.id) && !contacted.has(x.id)) b.push(btn('Mark contacted'", "  if (false) b.push(btn('Mark contacted'"],
  noinbound: ['/affiliates/studio.js', "  const applied = d.prospects.filter((x) => x.source === 'applied' && ['new', 'qualified'].includes(x.status));", '  const applied = [];'],
  showempty: ['/affiliates/studio.js', "const card = (title, body, meta = '', extraClass = '', icon = '') => (EMPTY_ONLY.test(body) ? ''", "const card = (title, body, meta = '', extraClass = '', icon = '') => (false ? ''"],
  moneyplain: ['/affiliates/studio.js', "  moneyTop(),\n  // A payment that needs chasing", "  // A payment that needs chasing"],
  moneyacct: ['/affiliates/studio.js', "    return `<span class=\"af-acct\" id=\"payAcct\">", "    return `<span class=\"af-ppc\" id=\"payAcctGone\">"],
  // Pay on links (20261204040000): the setting has to leave the form, or a
  // brand turns it on and nothing is saved.
  linkuisave: ['/affiliates/studio-core.js', '  if (f.credit_link_visits !== undefined) {', '  if (false) {'],
  // And it must stay hidden until the program rows carry the column, or a
  // workspace whose database is behind saves a column that is not there.
  linkuishown: ['/affiliates/studio.js', "const hasLinkCredit = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'credit_link_visits'));", 'const hasLinkCredit = () => true;'],
  // A link is minted before the copy is attempted and only its hash is
  // stored, so a row left unsent with a token must offer a replacement: with
  // only "Mark sent" it would claim a send of a link nobody can reach.
  // ── The outreach line (2026-12-11) ──────────────────────────────────────
  // One card at a time is the whole change; a lane that draws the list again
  // is the old screen with new markup.
  lanelist: ['/affiliates/studio.js',
    "    laneCur ? (laneCur.pr ? laneApplicantCard(laneCur.pr) : laneCur.ask ? laneAskCard(laneCur.ask) : laneDraftCard(laneCur.x))",
    "    lane.length ? lane.map((i) => (i.pr ? laneApplicantCard(i.pr) : i.ask ? laneAskCard(i.ask) : laneDraftCard(i.x))).join('')"],
  // A person who was just sent to must leave the line, or the one button
  // leaves you where you were and the next person needs a second press.
  lanestuck: ['/affiliates/studio.js',
    "    ...all.filter((x) => !S.justSent?.[x.id]).sort(byOld).map((x) => ({ k: x.id, x })),",
    '    ...all.sort(byOld).map((x) => ({ k: x.id, x })),'],
  // The Queue's channel filter must not reach the line (review of #1657).
  lanefiltered: ['/affiliates/studio.js',
    "    ...all.filter((x) => !S.justSent?.[x.id]).sort(byOld).map((x) => ({ k: x.id, x })),",
    "    ...toSend.filter((x) => !S.justSent?.[x.id]).sort(byOld).map((x) => ({ k: x.id, x })),"],
  // A failed message close after the person is archived must be said, not
  // reported as done (review of #1657).
  lanenotfitswallow: ['/affiliates/studio.js',
    "      throw new Error('They are archived, but their message did not close. Press Not a fit again.');",
    "      /* swallowed */"],
  // SILO sends from the person's own connected mailbox (Blake 2026-12-11:
  // "if connected, Silo uses your Gmail to send").
  lanesendcopy: ['/affiliates/studio.js',
    '    if (x.recipient_email && !x.token_id && canMail(snd)) {',
    '    if (false) {'],
  // An email that left cannot be un-sent; only a hand mark has an Undo.
  lanesendundo: ['/affiliates/studio.js',
    "${MANAGE && !S.justSent[x.id].via ? btn('Undo',",
    "${MANAGE ? btn('Undo',"],
  // The runner explains a refusal in `message`; the page must show it.
  lanesendmsg: ['/affiliates/studio.js',
    '  if (!res.ok) throw new Error(out.error || out.message || `The ${fn} service',
    '  if (!res.ok) throw new Error(out.error || `The ${fn} service'],
  // Actions switched off for the workspace: Connect Gmail would go nowhere.
  laneconnectoff: ['/affiliates/studio.js',
    "  if (!MANAGE || !snd || snd.off) return '';",
    "  if (!MANAGE || !snd) return '';"],
  // A lapsed sign-in must not offer a send that can only fail.
  maillapsedhidden: ['/affiliates/studio.js',
    "  (snd.lapsed || []).forEach((c) => rows.push(",
    "  [].forEach((c) => rows.push("],
  // Connect in Studio must bring the person back to Studio.
  mailfrom: ['/affiliates/studio.js',
    "      body: JSON.stringify({ ...body, from: 'affiliates' }),",
    '      body: JSON.stringify(body),'],
  // Coming back from the vendor must land on Outreach and say so.
  mailreturn: ['/affiliates/studio.js',
    '  if (done || failed) {',
    '  if (false) {'],
  // The strip shows, connected or not.
  mailnostrip: ['/affiliates/studio.js',
    "  const laneView = () => surface('Outreach', `${mailStrip()}${laneSentStrip}${",
    "  const laneView = () => surface('Outreach', `${laneSentStrip}${"],
  // Two mailboxes: the button pressed names the one SILO must send from.
  // Review of #1663: an AI app must not hide the mailbox send, and the Queue
  // must not offer Undo for a real send either.
  // The DM card's email field: the address must move the waiting message,
  // and a mistyped one must write nothing.
  laneemailnomove: ['/affiliates/studio.js',
    '      const moved = await moveWaitingToEmail(withEmail);',
    '      const moved = 0;'],
  // Editing a creator's email moves their waiting DM to email (the helper
  // both edits share since the DM card's field).
  editnomovehelper: ['/affiliates/studio.js',
    '      ? await moveWaitingToEmail({ ...x, ...row }) : 0;',
    '      ? 0 : 0;'],
  // The reply comes after the DM was sent (review of #1667).
  laneasknone: ['/affiliates/studio.js',
    "    ...awaitingEmail.map((x) => ({ k: `ask:${x.id}`, ask: x })),\n",
    ''],
  laneaskmove: ['/affiliates/studio.js',
    "    if (x.state !== 'sent') {",
    '    if (true) {'],
  laneaskrefused: ['/affiliates/studio.js',
    '    if (!S.lastDraftQueued) return `Saved ${email}, but',
    '    if (false) return `Saved ${email}, but'],
  laneemailbad: ['/affiliates/studio.js',
    "    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) throw new Error('That email address is not valid.');\n",
    ''],
  lanesendaihides: ['/affiliates/studio.js',
    "    if (canSend && !canMail(S.sender)) return { k: 'ai'",
    "    if (canSend) return { k: 'ai'"],
  lanesendqundo: ['/affiliates/studio.js',
    "    if (st.k === 'done') return S.justSent[x.id]?.via ? '' : `",
    "    if (st.k === 'done') return `"],
  lanesendvia: ['/affiliates/studio.js',
    "target: id, inputs: conn ? { connection_id: conn } : (via ? { connection: via } : {}) });",
    "target: id, inputs: {} });"],
  // Who fires it and who marks it off: the question Blake asked.
  lanenowork: ['/affiliates/studio.js',
    '      <footer class="af-lane-foot">${chain(w.steps)}<div class="af-lane-acts">${',
    '      <footer class="af-lane-foot">${\'\'}<div class="af-lane-acts">${'],
  // Skip means later, so it has to change who is in front of you.
  laneskipnoop: ['/affiliates/studio.js',
    '  const lane = [...laneAll.filter((i) => !laneSkip.has(i.k)), ...laneAll.filter((i) => laneSkip.has(i.k))];',
    '  const lane = [...laneAll];'],
  // An applicant waits on a person: they belong in the same line, at the front.
  laneappsout: ['/affiliates/studio.js',
    '    ...applied.map((a) => ({ k: `app:${a.id}`, pr: a })),\n',
    ''],
  // The card shows the message that will go out, never the placeholder.
  lanerawlink: ['/affiliates/studio.js',
    "    return esc(body).split(mark).join('<span class=\"af-mono af-lane-link\">their own sign-up link</span>');",
    '    return esc(body).split(mark).join(esc(\'{signup_link}\'));'],
  strandedrow: ['/affiliates/studio.js', '    if (!isDm(x) && x.recipient_email) {', '    if (false) {'],
  // And a replacement must be asked for twice: the link it cancels may
  // already be in somebody's inbox, above all on an exported row.
  relinkonepress: ['/affiliates/studio.js', "{ confirm: true, confirmText: 'Click again: their old link stops working', title: 'Copies the message with a replacement sign-up link", "{ title: 'Copies the message with a replacement sign-up link"],
  // And a refused clipboard must mark nothing: the person has no message.
  copyfailsent: ['/affiliates/studio.js', '      setStatus(`The clipboard refused. Copy this by hand, or press Copy a new link on the row:\\n\\n${text}`, \'info\');\n      return null;', "      setStatus('The clipboard refused.', 'info');"],
  moneyview: ['/affiliates/studio.js', "  const view = Object.prototype.hasOwnProperty.call(VIEWS, S.moneyView) ? S.moneyView : 'all';", "  const view = 'owed';"],
  explaindlg: ['/affiliates/studio.js', "  'order-explain': async ({ q }) => { S.orderLookup = true;", "  'order-explain': async ({ q }) => { S.orderLookup = false;"],
  editnomove: ['/affiliates/studio.js', "    if (row.contact_email && row.contact_email !== (x.contact_email || '').toLowerCase()) {", '    if (false) {'],
  tplsetup: ['/affiliates/studio.js', "    ...($('pBonus') ? { content_bonus: val('pBonus') } : {}),", "    ...($('pBonus') ? { content_bonus: val('pBonus') } : {}), outreach_subject: '', outreach_body: '',"],
  autopayearly: ['/affiliates/studio.js', "  const hasAutoPay = Object.prototype.hasOwnProperty.call(p, 'payout_mode');", '  const hasAutoPay = true;'],
  onerowstatus: ["/affiliates/studio.js", "  const shownRow = (g) => g.rows.find((x) => prospectInGroup(x, filter)) || g.x;", "  const shownRow = (g) => g.x;"],
  moreall: ["/affiliates/studio.js", "    const rows = group?.rows || [mp];", "    const rows = [mp];"],
  previewlock: ["/affiliates/portal.html", "    $('previewBar').hidden = false;\n    lockPage();\n", "    $('previewBar').hidden = false;\n"],
  previewkey: ["/affiliates/portal.html", "takeToken(PREVIEW ? 'silo_affiliate_portal_preview' : 'silo_affiliate_portal')", "takeToken('silo_affiliate_portal')"],
  previewmatch: ["/affiliates/portal.html", "  if (PREVIEW !== (r.preview === true)) {", "  if (false) {"],
  previewrenew: ["/affiliates/portal.html", "if (e.status === 404) return PREVIEW ? previewEnded() : expired();", "if (e.status === 404) return expired();"],
  previewbrands: ["/affiliates/portal.html", "  if (!PREVIEW) brandSwitcher();", "  brandSwitcher();"],
  previewhash: ["/affiliates/studio.js", "p_token_hash: await sha256Hex(raw)", "p_token_hash: raw"],
  // The unified Studio (2026-12-15).
  homenotfirst: ['/affiliates/studio.js', "programId: null, tab: 'home', peopleSub", "programId: null, tab: 'people', peopleSub"],
  dmmarksfirst: ['/affiliates/studio.js', '    (S.dmCopied ||= new Set()).add(id);\n', '    (S.dmCopied ||= new Set()).add(id); await markSentByHand([id]);\n'],
  pressnoline: ['/affiliates/studio.js', '      if (lineTab && stillHere()) S.pressed = { ok: true, msg, undo: S.pressedUndo || null };\n', ''],
  failnoretry: ['/affiliates/studio.js', "${p.act ? btn('Try again'", "${false ? btn('Try again'"],
  ovnoprog: ['/affiliates/studio.js', "'id, program_id, affiliate_id, order_id, order_day, basis,", "'id, affiliate_id, order_id, order_day, basis,"],
  lensnofilter: ['/affiliates/studio.js', '  if (company && S.lens !== ALL_LENS && full) S.d = lensData(full, S.lens);\n', ''],
  applyskip: ['/affiliates/studio.js', "    if (x && !['approved', 'invited'].includes(x.status)) {\n      const ok = await updateRows(", "    if (false) {\n      const ok = await updateRows("],
  tagnolens: ['/affiliates/studio.js', "  'lens-set': async ({ v }) => { $('programSel').value = v; await setLens(v); return null; },", "  'lens-set': async () => null,"],
};
const MUT = process.env.AFFILIATE_UI_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
// Asked before anything runs: a sweep stops at the first failed assertion, so
// an early one must not get in ahead of a pattern a later page would find gone.
if (MUT) {
  const [file, from] = MUTATIONS[MUT];
  const on = ['..', '../..', '../../..'].map((up) => path.join(__dirname, up, file)).filter((p) => fs.existsSync(p));
  if (!on.some((p) => fs.readFileSync(p, 'utf8').includes(from))) stale(MUT, file);
}
// The flow is PARTS stretches that each open their own pages. A run always goes
// through every one of them; V2_TEST_START only says which comes first, so a
// guard can begin where it is known to be caught instead of minutes earlier.
// A wrong start costs time, never a result.
const PARTS = 11;
const START = Number(process.env.V2_TEST_START || 0);
assert.ok(Number.isInteger(START) && START >= 0 && START < PARTS, `No part ${process.env.V2_TEST_START} to start at`);
const order = [...Array(PARTS).keys()].sort((a, b) => (b === START) - (a === START) || a - b);
const transform = (rel, source) => {
  // Every plain run re-checks EVERY mutation's pattern against the file it
  // belongs to. A sweep only asks "did the suite fail?", so a pattern that has
  // drifted out of the source fails for the wrong reason and reads exactly
  // like a guard under test -- the guard is then untested for as long as
  // nobody looks. Four of these had drifted at once after one refactor.
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  // A pattern that no longer matches the source is the dangerous case: the
  // suite then fails for the wrong reason and a sweep that only asks "did it
  // fail?" reads a stale mutation as a guard under test. Exit 3 so the sweep
  // can tell the two apart.
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const CO = 'test-company';
const PROG = '11111111-1111-4111-8111-111111111111';
const AFF = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();
// Order days are RELATIVE, because the figures that read them are: Home,
// Money and Records all measure a rolling window ending today, so a fixture
// pinned to fixed dates stops meaning what it says the day it falls out of
// that window. The mixed-currency company figures below were written in
// November 2026 against '2026-11-01' and went red in December for exactly
// that reason, with nothing wrong in the page.
const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const DAY_A1 = dayAgo(3); const DAY_A2 = dayAgo(2); const DAY_EUR = dayAgo(1);
const tables = {
  profiles: [{ id: 'u1', name: 'Dana Ops', email: 'dana@brand.invalid', role: 'admin', is_active: true }],
  entities: [{ id: CO, title: 'Brand A' }],
  affiliate_programs: [{
    id: PROG, company_entity_id: CO, name: 'Creators', slug: 'creators', status: 'active', niche: 'trail running',
    platforms: ['youtube'], geographies: ['US'], intake_mode: 'open', commission_kind: 'percent_of_net', commission_percent: 10,
    commission_fixed_cents: null, currency: 'USD', attribution_window_days: 0, code_precedence: 'first_affiliate_code',
    refund_hold_days: 30, payout_minimum_cents: 0, payout_method: 'manual', discovery_max_cost_usd: 0.5,
    terms_markdown: 'Be honest.', terms_version: 2, created_at: now,
  }],
  affiliate_program_health_v: [{ company_entity_id: CO, program_id: PROG, prospects_new: 1, prospects_approved: 0, outreach_approved: 0, outreach_exported: 0, outreach_marked_sent: 0, affiliates_active: 1, codes_active: 1, codes_never_seen: 0, attributions_earning: 1, attributions_ambiguous: 1 }],
  affiliate_prospect_sources: [{ id: 's1', company_entity_id: CO, program_id: PROG, kind: 'serp_query', query: 'trail running youtube', location_code: 2840, language_code: 'en', enabled: true, max_results: 30, created_at: now }],
  affiliate_discovery_runs: [{ id: 'r1', company_entity_id: CO, program_id: PROG, query: 'trail running youtube', started_at: now, dry_run: false, status: 'ok', results_returned: 30, profiles_recognized: 4, prospects_new: 1, emails_found: 0, suppressed_skipped: 0, cost_usd: 0.002 }],
  affiliate_prospects: [{ id: 'p1', company_entity_id: CO, program_id: PROG, display_name: 'Sam Runs', platform: 'youtube', handle: '@samruns', profile_url: 'https://www.youtube.com/@samruns', contact_email: null, source: 'serp', source_url: 'https://www.youtube.com/@samruns', collected_at: now, evidence: { title: 'Sam Runs', snippet: 'Trail running every week', query: 'trail running youtube', followers: 12400, followers_source_url: 'https://www.youtube.com/@samruns', followers_as_of: '2026-11-09', profile_image_url: 'https://photos.invalid/samruns.png', profile_image_source_url: 'https://www.youtube.com/@samruns', profile_image_as_of: '2026-11-09', creator_profile: { version: 1, engagement: { avg_views: 4000, rate: 0.02, sample: 12, source: 'youtube_api' }, topics: { value: ['Running'] }, brand_mentions: { domains: [{ domain: 'shoe.example', videos: 3 }], sponsored_videos: 2, sample: 12 }, other_profiles: [{ platform: 'instagram', profile_url: 'https://www.instagram.com/samruns' }] } }, confidence: 0.45, confidence_basis: 'recognised youtube profile; niche words in title', status: 'new', customer_match_status: 'likely', customer_match_score: 0.8, customer_match_basis: 'exact name match, and their handle carries the same name', customer_order_count: 2, customer_last_order_at: '2026-07-20T18:00:00Z', customer_lifetime_spend: 321, customer_matched_at: now },
    { id: 'p-nobuy', company_entity_id: CO, program_id: PROG, display_name: 'Never Bought', platform: 'tiktok', handle: '@neverbought', profile_url: 'https://www.tiktok.com/@neverbought', contact_email: null, source: 'serp', collected_at: now, evidence: { profile_image_url: 'https://photos.invalid/neverbought.png', profile_image_source_url: 'https://www.tiktok.com/@neverbought', profile_image_as_of: '2026-11-09' }, status: 'new', customer_match_status: 'none', customer_matched_at: now }],
  affiliate_suppressions: [],
  affiliate_outreach_drafts: [], affiliate_outreach_batches: [],
  affiliates: [{ id: AFF, company_entity_id: CO, program_id: PROG, display_name: 'Pat Trails', contact_email: 'pat@creator.invalid', status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now, from_prospect_id: 'p1' }],
  affiliate_codes: [{ id: 'c1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10', starts_on: '2026-10-01', ends_on: null, status: 'active', verified_at: now, first_seen_order_id: '1001' }],
  affiliate_links: [],
  affiliate_attributions: [
    { id: 'a1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: '1001', order_number: '#1001', order_day: DAY_A1, order_currency: 'USD', codes_on_order: 1, matched_code: 'PAT10', basis: 'single_affiliate_code', gross_subtotal_cents: 5000, refunded_subtotal_cents: 0, commissionable_cents: 5000 },
    { id: 'a2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: '1002', order_number: '#1002', order_day: DAY_A2, order_currency: 'USD', codes_on_order: 1, matched_code: 'PAT10', basis: 'refunds_not_measured', gross_subtotal_cents: 7000, refunded_subtotal_cents: null, commissionable_cents: null },
  ],
  affiliate_performance_v: [{ company_entity_id: CO, program_id: PROG, affiliate_id: AFF, attributed_orders: 1, orders_with_unknown_base: 0, gross_subtotal_cents: 5000, refunded_subtotal_cents: 0, commissionable_cents: 5000, order_currency: 'USD' }],
  affiliate_commission_periods: [{ id: 'per1', company_entity_id: CO, program_id: PROG, period_start: '2026-10-01', period_end: '2026-10-31', status: 'under_review' }],
  affiliate_period_totals_v: [{ company_entity_id: CO, program_id: PROG, period_id: 'per1', currency: 'USD', amount_cents: 123456, entry_count: 412 }],
  affiliate_commission_ledger: [{ id: 'l1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'accrual', amount_cents: 500, currency: 'USD', rate_kind: 'percent_of_net', rate_value: 10, basis_cents: 5000, order_id: '1001', created_at: now }],
  affiliate_balances_v: [{ company_entity_id: CO, program_id: PROG, affiliate_id: AFF, currency: 'USD', earned_cents: 500, refund_adjustment_cents: null, claimed_cents: 0, paid_cents: 0, unclaimed_cents: 500 }],
  affiliate_payouts: [], affiliate_payout_items: [],
  affiliate_notifications: [],
  affiliate_feed_items: [{ id: 'f1', company_entity_id: CO, program_id: PROG, kind: 'product', source_id: 'trail-hat', title: 'Trail Hat', image_url: null, product_path: '/products/trail-hat', shared_at: now }],
  launch_calendar: [{ id: 'lc1', company_entity_id: CO, title: 'Spring Drop', launch_date: '2099-03-01', launch_image_url: 'https://cdn.invalid/spring.png', landing_page_url: 'https://brand.invalid/collections/spring', status: 'planned' }],
  shopify_connections: [{ company_entity_id: CO, shop_domain: 'brand-a.myshopify.com', is_active: true }, { company_entity_id: CO, shop_domain: 'brand-a-retail.myshopify.com', is_active: true }],
  products_master: [{ company_entity_id: CO, product_title: 'Trail Hat', product_type: 'Hat', image_url: null, shopify_handle: 'trail-hat' }],
  entity_memberships: [{ entity_id: CO, user_id: 'u1' }],
};
// People is where the page opens now (Blake 2026-11-20), so that is the
// panel that renders first; the program's numbers are one tab along.
const ready = () => { const el = document.getElementById('prospectsBody'); return !!el && el.innerHTML.trim().length > 0; };
// Overview has drawn (or the page said there is no program yet).
const homeReady = () => { const el = document.getElementById('homeBody'); return !!el && el.innerHTML.trim().length > 0 && !el.querySelector('.af-skel-wrap'); };
// People ▸ Find creators / Your customers / Affiliates list: the old lists,
// the way a person opens them. Once one is open its sub-tabs switch between them.
const toClassic = async (p, k) => {
  await p.click('#tabs [data-tab="people"]');
  await p.waitForFunction(() => !!document.querySelector('#peopleBody [data-act="people-more"], #peopleBody [data-act="people-line"], #peopleBody [data-act="person-close"]'), null, { timeout: 10000 }).catch(() => {});
  // Your customers is a chip beside Everyone, opened in place.
  if (k === 'customers') {
    if (await p.$('#peopleBody [data-act="people-line"]')) await p.click('#peopleBody [data-act="people-line"]');
    if (await p.$('#peopleBody [data-act="person-close"]')) await p.click('#peopleBody [data-act="person-close"]');
    await p.click('#peopleBody [data-act="people-stage"][data-k="customers"]'); return;
  }
  if (await p.$('#peopleBody [data-act="people-line"]')) { await p.click(`#peopleSubtabs [data-k="${k}"]`); return; }
  if (await p.$('#peopleBody [data-act="person-close"]')) await p.click('#peopleBody [data-act="person-close"]');
  const at = `#peopleBody [data-act="people-classic"][data-k="${k}"]`;
  if (!(await p.$(at))) await p.click('#peopleBody [data-act="people-more"]');
  await p.click(at);
};
const toFindCreators = (p) => toClassic(p, 'discovery').catch(() => {});
// The Message queue, Records and the program report open from People's
// ··· (and Overview), never from a tab of their own.
const openPlace = async (p, k) => {
  await closeDialog(p);
  // The Message queue is a tab of its own (Blake's vet, 2026-12-15).
  if (k === 'comms') { await p.click('#tabs [data-tab="comms"]'); return; }
  await p.click('#tabs [data-tab="people"]');
  if (await p.$('#peopleBody [data-act="people-line"]')) await p.click('#peopleBody [data-act="people-line"]');
  if (await p.$('#peopleBody [data-act="person-close"]')) await p.click('#peopleBody [data-act="person-close"]');
  if (!(await p.$(`#peopleMore [data-act="go-tab"][data-t="${k}"]`))) await p.click('#peopleBody [data-act="people-more"]');
  await p.click(`#peopleMore [data-act="go-tab"][data-t="${k}"]`);
};
// Nothing is folded away (Blake, 2026-11-13): detail and admin views live,
// open, on the Records tab.
// Codes, links and new creators are added from People (2026-11-17: fewer forms).
// A modal left open covers the tabs, as it does for a person: close it first.
const closeDialog = (page) => page.evaluate(() => document.getElementById('afDialog')?.close());
// The program's numbers sit on the Program tab, one along from People, and
// only the open tab renders.
// Outreach is one list at a time now, picked from chips (Blake 2026-11-20).
// The queue's state chips are a radio row, the other chips are tabs, so a
// chip is "on" at aria-selected or aria-checked (2026-11-25).
const commsChip = async (p, k) => {
  await p.click(`#outreachBody [data-act="comms-tab"][data-k="${k}"]`);
  await p.waitForFunction((x) => [...document.querySelectorAll(`#outreachBody [data-act="comms-tab"][data-k="${x}"]`)]
    .some((el) => el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true'), k, { timeout: 5000 });
};
// The template and SILO's own emails have no chip of their own: they open
// from the overflow menu (Blake 2026-12-02, fewer touchpoints).
const commsMenu = async (p, k) => {
  await p.click('#outreachBody [data-act="comms-more"]');
  await p.waitForFunction((x) => !!document.querySelector(`#afDialogBody [data-act="comms-tab"][data-k="${x}"]`), k, { timeout: 5000 });
  await p.click(`#afDialogBody [data-act="comms-tab"][data-k="${k}"]`);
  await p.waitForFunction(() => !document.getElementById('afDialog')?.open, null, { timeout: 5000 });
};
// The full list -- channel chips, the AI hand-off, Queue to send, Mark as
// sent, the CSV and Delete -- is the Queue view now, behind the ··· menu
// (Blake 2026-12-11: Outreach itself is a line, one person at a time).
// Once on the Queue, it is a chip rather than a menu entry, so a second
// call is a no-op.
const toQueue = async (p) => {
  const on = await p.evaluate(() => [...document.querySelectorAll('#outreachBody [data-act="comms-tab"][data-k="queue"]')]
    .some((el) => el.getAttribute('aria-selected') === 'true'));
  if (!on) await commsMenu(p, 'queue');
};
// The line can draw itself again while late reads land, which empties a
// field typed into too early: type, let it settle, and type again if so.
const fillLaneEmail = async (p, v) => {
  for (let i = 0; i < 5; i += 1) {
    await p.fill('#outreachBody #laneEmail', v);
    await p.waitForTimeout(300);
    if (await p.$eval('#outreachBody #laneEmail', (e) => e.value).catch(() => '') === v) return;
  }
  throw new Error('the email field kept emptying');
};
const toProgram = async (p) => { await openPlace(p, 'overview'); await p.waitForFunction(() => !!document.getElementById('overviewBody')?.innerHTML.trim(), null, { timeout: 5000 }); };
// People is two sub-tabs now (Blake 2026-11-20): Affiliates and Discovery.
// Clicking anything in the creators list means picking Discovery first.
const toDiscovery = async (page) => {
  await closeDialog(page);
  await toClassic(page, 'discovery');
  await page.waitForSelector('#prospectsBody', { state: 'visible', timeout: 5000 });
};
// One sub-tab shows one list. `hidden` on a flex box does nothing without a
// CSS rule, which is how both lists showed at once (Blake 2026-11-20).
const peopleSubVisible = (page) => page.evaluate(() => ({
  aff: !!document.getElementById('affiliatesBody')?.offsetParent,
  pros: !!document.getElementById('prospectsBody')?.offsetParent,
}));
// Find creators opens its fields under the control row (2026-11-25).
const openFind = async (page) => {
  await toDiscovery(page);
  if (await page.$('#prospectsBody #rsFocus')) return;
  await page.click('#prospectsBody [data-act="d-find-open"]');
  await page.waitForSelector('#prospectsBody #rsFocus', { timeout: 5000 });
};
// A creator row shows one button; the rest are behind More, in the pop-up.
const openProspectMore = async (page, id) => {
  await toDiscovery(page);
  if (await page.$(`#prospectsBody [data-act="prospect-more"][data-id="${id}"]`)) {
    // The last row sits under the status line, so it is pressed away as a
    // person would, rather than waited out for five seconds. The look and the
    // press are one step in the page: the line hides itself on a timer, and a
    // press sent after it went would wait for a line that is not coming back.
    await page.$eval(`#prospectsBody [data-act="prospect-more"][data-id="${id}"]`, (el) => {
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (top?.id === 'status') top.click();
    });
    await page.click(`#prospectsBody [data-act="prospect-more"][data-id="${id}"]`);
    await page.waitForSelector('#afDialogBody .af-actions', { timeout: 5000 });
  }
};
// Lists are the default now (Blake 2026-11-20), so a card test picks Tiles.
const toTiles = async (page, body = '#prospectsBody') => {
  if (await page.$(`${body} .af-item--catalog`)) return;
  await page.click(`${body} [data-act="view-set"][data-v="tiles"]`);
  await page.waitForSelector(`${body} .af-item--catalog`, { timeout: 5000 });
};
// Back to the Affiliates sub-tab: its list is hidden while Discovery is up.
const toAffiliates = async (page) => {
  await closeDialog(page);
  await toClassic(page, 'affiliates');
  await page.waitForSelector('#affiliatesBody', { state: 'visible', timeout: 5000 });
};
// Your Customers opens with its filters folded away (2026-11-25); this opens
// them when a test needs one of the boxes.
const openCustFilters = async (page) => {
  if (await page.$('#customersBody #custConsent')) return;
  await page.click('#customersBody [data-act="cust-filter-open"]');
  await page.waitForSelector('#customersBody #custConsent', { timeout: 5000 });
};
// A row shows the one button that moves the person along; everything else is
// in that row's More menu (2026-11-25). These find a button wherever it now
// lives: on the row, or in the menu for that person.
const affScope = async (page, sel) => {
  if (await page.$(`#affiliatesBody ${sel}`)) return `#affiliatesBody ${sel}`;
  const id = (sel.match(/data-id="([^"]+)"/) || [])[1];
  // The menu button carries the AFFILIATE's id; a button inside it may carry
  // another (an invite is keyed by the prospect), so fall back to the only
  // menu on the list.
  let moreSel = id ? `#affiliatesBody [data-act="aff-more"][data-id="${id}"]` : '#affiliatesBody [data-act="aff-more"]';
  if (!(await page.$(moreSel))) moreSel = '#affiliatesBody [data-act="aff-more"]';
  if (!(await page.$(moreSel))) return null;
  await page.click(moreSel);
  await page.waitForSelector('#afDialogBody', { timeout: 5000 }).catch(() => {});
  return (await page.$(`#afDialogBody ${sel}`)) ? `#afDialogBody ${sel}` : null;
};
const affHas = async (page, sel) => {
  const at = await affScope(page, sel);
  if (at && at.startsWith('#afDialogBody')) await closeDialog(page);
  return !!at;
};
const affClick = async (page, sel, times = 1) => {
  const at = await affScope(page, sel);
  if (!at) throw new Error(`no affiliate button for ${sel}`);
  for (let i = 0; i < times; i += 1) await page.click(at);
  return at;
};
// Add code / Add link sit on the row only while they are the step that moves
// the person along; otherwise they are in the row's More menu (2026-11-25).
const openCodeTool = async (page, k = 'code') => {
  await toAffiliates(page);
  if (await page.$(`#affiliatesBody [data-act="aff-tool"][data-k="${k}"]`)) {
    await page.click(`#affiliatesBody [data-act="aff-tool"][data-k="${k}"]`);
  } else {
    await page.click('#affiliatesBody [data-act="aff-more"]');
    await page.waitForSelector(`#afDialogBody [data-act="aff-tool"][data-k="${k}"]`, { timeout: 5000 });
    await page.click(`#afDialogBody [data-act="aff-tool"][data-k="${k}"]`);
  }
  await page.waitForSelector(k === 'code' ? '#afDialogBody #cCode' : '#afDialogBody #lDest', { timeout: 5000 });
};
const openAddCreators = async (page) => {
  await closeDialog(page);
  await page.click('#tabs [data-tab="people"]');
  if (!(await page.$('#afDialogBody #mpName'))) { await toDiscovery(page); await page.click('#prospectsBody [data-act="add-creators"]'); }
  await page.waitForSelector('#afDialogBody #mpName', { timeout: 5000 });
};
const openRecords = async (page) => {
  await closeDialog(page);
  await openPlace(page, 'records');
  await page.waitForFunction(() => !!document.querySelector('#recordsBody .bcn-card'), null, { timeout: 5000 });
};
// Records shows one list at a time, picked by chip (Blake 2026-11-17).
const recTab = async (page, k) => { await page.click(`#recordsBody [data-act="rec-tab"][data-k="${k}"]`); await page.waitForSelector(`#recordsBody [data-k="${k}"][aria-selected="true"]`, { timeout: 5000 }); };
// The portal shows one tab at a time (Blake 2026-11-17).
const tab = (page, k) => page.click(`#tabs [data-tab="${k}"]`);
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent || '', sel);

(async () => {
  const suite = await startSuite({ transform });
  // Studio opens on Overview now (Blake 2026-12-15). Most of this file was
  // written against the lists People used to open on, which are still one
  // press away (People ▸ Find creators): every staff page is opened, waits
  // for Overview, and then takes that press -- so each test below still
  // starts where it always did, through the buttons a person would use.
  const rawOpen = suite.open.bind(suite);
  suite.open = async (path, t, opts = {}) => {
    if (!String(path).startsWith('/v2/affiliates/index.html') || opts.landing === 'raw') return rawOpen(path, t, opts);
    if (opts.landing === 'home') {
      return rawOpen(path, t, opts.landing === 'home' ? { ...opts, ready: homeReady } : opts);
    }
    // A page sent elsewhere on purpose (back from a sign-in lands on the
    // Message queue) is waited for where it went.
    const orig = opts.ready || ready;
    const page = await rawOpen(path, t, { ...opts, ready: `(${homeReady})() || (document.querySelector('[data-panel="home"]')?.hidden === true && (${orig})())` });
    if (await page.evaluate(() => document.querySelector('[data-panel="home"]')?.hidden === true)) return page;
    await toFindCreators(page);
    await page.waitForFunction(opts.ready || ready, null, { timeout: 20000 });
    return page;
  };
  const errors = [];
  const ran = [];
  // For affiliate-studio.starts.json, which says where each guard begins.
  if (MUT) process.on('exit', () => console.log(`  Ended in part ${order[ran.length] ?? 'none'}, having started at ${START}`));
  try {
    // Not indented, so the flow below keeps its history.
    // What a browser remembers after the first part, which every later one leans
    // on; the first part itself needs a browser that has never been here.
    const remembers = async (saved) => {
      const blank = await suite.context.newPage();
      await blank.goto(`${suite.base}/v2/avatar.js`);
      await blank.evaluate((all) => { localStorage.clear(); for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); }, saved);
      await blank.close();
    };
    for (const part of order) {
    if (START && part === START) {
      await remembers({ 'silo.affiliates.view': 'tiles', [`silo.affiliates.autorefresh.${PROG}`]: String(Date.now()),
        [`silo.affiliates.discoveryseen.${CO}.test-user`]: String(Date.now()) });
    }
    if (START && part === 0) await remembers({});
    // ── staff page, as a manager ──────────────────────────────────────────
    const AD_IMG = `${CO}/${'ab12'.repeat(16)}.jpg`;
    const PHOTO_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await suite.context.route('https://photos.invalid/samruns.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO_PNG }));
    const researchCalls = [];
    await suite.context.route('**/functions/v1/affiliate-research', (route) => {
      const body = JSON.parse(route.request().postData() || '{}'); researchCalls.push(body);
      if (body.action === 'refresh_photos') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 3, stored: 2 }) });
      if (body.action === 'import') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kept: 2, prospects_new: 2, prospects_updated: 0, skipped_minors: 1, skipped_not_profile: 0, suppressed_skipped: 0 }) });
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ run_id: 'r9' }) });
    });
    if (part === 0) {
    const page = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
      ad_studio_ads: () => [
        { ad_id: 'ad1', ad_name: 'Mud season v2', title: 'Mud season', body: 'Grip that holds.', link_path: '/products/mud-shoe', image_path: `test-company/${'ab12'.repeat(16)}.jpg`, image_shared_by: 1, recent_spend: 50, last_day: '2026-11-08', effective_status: 'ACTIVE' },
        { ad_id: 'ad2', ad_name: 'Catalog', title: 'All releases', body: 'x', image_path: `test-company/${'cd34'.repeat(16)}.jpg`, image_shared_by: 9, recent_spend: 90, last_day: '2026-11-08' },
        { ad_id: 'ad3', ad_name: 'No picture', title: 'Text only', body: 'y', image_path: null, recent_spend: 10, last_day: '2026-11-08' }] } });
    page.on('pageerror', (e) => errors.push(e.message));
    // One program: nothing to switch between, so no Program switcher.
    await page.waitForFunction(() => (document.getElementById('programSel')?.options.length || 0) > 0, null, { timeout: 8000 }).catch(() => {});
    R.ok('a workspace with one program shows no Program switcher', await page.evaluate(() => !document.getElementById('programSel')?.offsetParent));
    // A code imported from another affiliate app is live in one store as that
    // app's own discount (brand_discount_id), and SILO made it in the other:
    // in both stores, not "1 of 2" (Blake 2026-12-16).
    {
      const two = ['a.myshopify.com', 'b.myshopify.com'];
      const im = await suite.open('/v2/affiliates/index.html', { ...tables,
        affiliate_programs: [{ ...tables.affiliate_programs[0], shop_domains: two }],
        affiliate_code_shops: [
          { id: 'cs1', company_entity_id: CO, code_id: 'c1', shop_domain: two[0], shopify_discount_id: null, brand_discount_id: 'gid://shopify/DiscountCodeNode/88' },
          { id: 'cs2', company_entity_id: CO, code_id: 'c1', shop_domain: two[1], shopify_discount_id: 'gid://shopify/DiscountCodeNode/99' }] },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      im.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(im);
      await toClassic(im, 'affiliates');
      await im.waitForSelector('#affiliatesBody .af-code-pill', { timeout: 8000 });
      const pills = await text(im, '#affiliatesBody');
      R.ok('a code live in one store as the brand\'s own discount counts as being in that store', /PAT10/.test(pills) && !/of 2 stores/.test(pills));
      await im.close();
    }
    // A live code short of a store: the chip itself adds it to the rest, and
    // the table has one press for every such code (Blake 2026-12-16: "its not
    // evident here").
    {
      const two = ['a.myshopify.com', 'b.myshopify.com'];
      const sh = await suite.open('/v2/affiliates/index.html', { ...tables,
        affiliate_programs: [{ ...tables.affiliate_programs[0], shop_domains: two }],
        affiliate_code_shops: [
          { id: 'cs2', company_entity_id: CO, code_id: 'c1', shop_domain: two[1], shopify_discount_id: 'gid://shopify/DiscountCodeNode/99' }] },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true },
        edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c1', code: 'PAT10', shop: two[0], filled: true, status: 'created' }] } } } });
      sh.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(sh);
      await toClassic(sh, 'affiliates');
      await sh.waitForSelector('#affiliatesBody .af-code-pill', { timeout: 8000 });
      R.ok('a code short of a store is a pressable chip', await sh.evaluate(() => Boolean(document.querySelector('#affiliatesBody button.af-code-pill[data-act="code-make"][data-id="c1"]'))));
      const all = sh.locator('[data-act="code-fill-all"]');
      R.ok('the table offers one press for every short code', (await all.count()) === 1 && /Add to all stores \(1\)/.test(await all.innerText()));
      await all.click();
      await sh.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'create_shopify_codes'), null, { timeout: 5000 }).catch(() => {});
      const made = await sh.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.body).find((b) => b?.action === 'create_shopify_codes'));
      R.eq(made?.code_ids, ['c1'], 'that press asks SILO to add the short code to the rest');
      // The press's result is in view wherever the page was scrolled to: the
      // banner used to sit at the top and scroll away (Blake 2026-12-16).
      await sh.setViewportSize({ width: 1280, height: 360 });
      await sh.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); document.querySelector('.silo-main')?.scrollTo?.(0, 1e6); });
      R.ok('the page really is scrolled for this check', await sh.evaluate(() => window.scrollY > 0 || (document.querySelector('.silo-main')?.scrollTop || 0) > 0));
      await sh.waitForFunction(() => { const el = document.getElementById('status'); return el && !el.hidden && el.textContent.trim(); }, null, { timeout: 5000 }).catch(() => {});
      const inView = await sh.evaluate(() => { const el = document.getElementById('status'); if (!el || el.hidden) return false; const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight; });
      R.ok('a press\'s result stays in view after scrolling', inView);
      await sh.close();
    }
    // Which code the rep's links use, and pausing ONE code (2026-12-17: a
    // rep asked for a new code, an admin added it beside the old one, and the
    // portal went on handing out the old one because it started later).
    {
      const codes = [
        { id: 'c1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10', starts_on: '2026-10-01', ends_on: null, status: 'active', created_at: '2026-10-01T00:00:00Z', is_link_code: false, paused_at: null, shopify_discount_id: 'gid://shopify/DiscountCodeNode/1' },
        // Added later, starting EARLIER: the replacement.
        { id: 'c2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PATNEW', starts_on: '2026-09-01', ends_on: null, status: 'active', created_at: '2026-10-02T00:00:00Z', is_link_code: false, paused_at: null, shopify_discount_id: 'gid://shopify/DiscountCodeNode/2' },
      ];
      const lc = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_codes: codes },
        { ready, rpc: { can_manage_affiliate_programs: true },
          edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c2', code: 'PATNEW', status: 'paused' }] } } } });
      lc.on('pageerror', (e) => errors.push(e.message));
      await openRecords(lc);
      await recTab(lc, 'codes');
      await lc.waitForSelector('#recordsBody [data-act="code-link"], #recordsBody .bcn-table', { timeout: 8000 });
      const rowOf = (code) => lc.evaluate((c) => {
        const tr = [...document.querySelectorAll('#recordsBody tr')].find((r) => (r.textContent || '').includes(c));
        return tr ? tr.innerText : '';
      }, code);
      R.ok('the newest code is the one the links use', /links use this/i.test(await rowOf('PATNEW')));
      R.ok('and the code it replaced offers the switch instead', /Use for links/i.test(await rowOf('PAT10')));
      const useFor = await lc.$('#recordsBody [data-act="code-link"][data-id="c1"]');
      if (useFor) {
        await useFor.click();
        const named = await lc.waitForFunction(() => (window.__QUERIES__ || []).some((q) => q.table === 'affiliate_codes' && q._op === 'update' && q.patch && q.patch.is_link_code === true), null, { timeout: 5000 }).then(() => true).catch(() => false);
        R.ok('pressing it names that code for the rep\'s links', named);
      } else {
        R.ok('pressing it names that code for the rep\'s links', false);
      }
      // Pause: the code goes off at checkout and SILO records the pause, with
      // Retire still the way to end a code for good.
      await lc.click('#recordsBody [data-act="code-pause"][data-id="c2"]');
      await lc.waitForFunction(() => (window.__QUERIES__ || []).some((q) => q.table === 'affiliate_codes' && q._op === 'update' && q.patch && q.patch.paused_at), null, { timeout: 5000 });
      await lc.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body && c.body.action === 'set_shopify_codes_active' && c.body.active === false), null, { timeout: 5000 });
      const sent = await lc.evaluate(() => (window.__EDGE_CALLS__ || []).map((c) => c.body).filter((b) => b && b.action === 'set_shopify_codes_active').pop());
      R.eq(sent.code_ids, ['c2'], 'pausing one code switches off that code alone in Shopify');
      await lc.close();
    }
    if (process.env.UNIFY_SHOT) {
      const dir = process.env.UNIFY_SHOT;
      await page.setViewportSize({ width: 1360, height: 900 });
      await page.click('#tabs [data-tab="home"]'); await page.waitForSelector('#homeKpis');
      await page.screenshot({ path: `${dir}/1-overview.png`, fullPage: true });
      await page.click('#tabs [data-tab="people"]');
      if (await page.$('#peopleBody [data-act="people-line"]')) await page.click('#peopleBody [data-act="people-line"]');
      await page.waitForSelector('#peopleTable');
      await page.screenshot({ path: `${dir}/2-people.png`, fullPage: true });
      await page.click('#peopleTable [data-act="person-open"]');
      await page.waitForSelector('#personPage');
      await page.screenshot({ path: `${dir}/3-person.png`, fullPage: true });
      await page.click('#peopleBody [data-act="person-close"]');
      await toFindCreators(page);
    }
    // Five tabs (Blake 2026-12-15): Overview, People, Money, Share, Settings.
    // The Message queue, Records and the program report open from People.
    R.eq(await page.evaluate(() => [...document.querySelectorAll('#tabs [data-tab]')].map((b) => b.childNodes[0].textContent.trim())), ['Overview', 'People', 'Message queue', 'Money', 'Share', 'Settings'], 'the page has six tabs, Overview first, the Message queue its own tab');
    R.ok('nothing on the page folds open', !(await page.$('details')));
    R.ok('the Ask SILO bar is behind the header ···', await page.evaluate(() => document.getElementById('askBar')?.hidden === true && !!document.getElementById('btnAskToggle')));
    await openPlace(page, 'overview');
    await page.waitForFunction(() => !!document.querySelector('#overviewBody .bcn-card'), null, { timeout: 5000 });
    const over = await text(page, '#overviewBody');
    R.has(over, 'Sales from codes', 'Overview leads with how the program is doing');
    R.has(over, '$50', 'sales come from the EARNING attribution only, not the refused one');
    R.has(over, 'Commission unpaid', 'owed money is what has not been paid, not what no payout has claimed');
    R.has(over, 'Top affiliates', 'Overview names who is carrying the program');
    R.has(over, 'Reach out', 'Overview names who needs a message');
    R.has(over, 'PAT10', 'a live code with no order is a reason to reach out');
    R.ok('the nudge can be copied', !!(await page.$('#overviewBody [data-act="ov-copy"]')));
    R.ok('the window can be widened', !!(await page.$('#overviewBody [data-act="ov-window"]')));
    R.not(over, 'undefined', 'no number renders as undefined');
    R.not(over, 'NaN', 'no number renders as NaN');
    R.ok('the strip above the tabs does not repeat the To do list', !(await page.evaluate(() => {
      const el = document.getElementById('nextStep');
      return el && !el.hidden && el.textContent.trim().length > 0;
    })));
    const next = over;
    R.has(next, '1 creator to look at', 'the next-step line says what to do now');
    R.has(next, 'not credited', 'uncredited code orders are surfaced');
    R.has(next, 'Needs you', 'everything waiting on a person is one list');
    R.has(next, 'earnings to pay', 'unpaid earnings are on the list for a manager');
    R.has(next, 'Running on its own', 'what runs by itself is shown, not explained');
    R.has(next, 'Commissions update nightly', 'nightly commissions are listed as running');
    R.not(await text(page, '#prospectsBody'), 'Fit is scored', 'no scoring jargon on the main list');
    await openRecords(page);
    const chipsR = await page.evaluate(() => [...document.querySelectorAll('#recordsBody [data-act="rec-tab"]')].map((x) => x.textContent));
    R.ok('Records is chips, one list at a time', chipsR.length >= 3 && chipsR[0] === 'Codes');
    await recTab(page, 'team');
    const ov = await text(page, '#recordsBody');
    R.has(ov, 'Outreach to prospects', 'Records states how each part works');
    R.ok('a live, successful run makes discovery verified', /Discovery\s*verified/.test(ov))
    R.not(ov, 'Stripe Connect', 'an unbuilt feature is not advertised')
    R.not(ov, 'SILO never', 'the overview says how it works, not what SILO does not do')
    R.not(ov, 'Incremental sales', 'the card lists what SILO does, not what it does not')
    R.ok('a code seen on an order makes code tracking verified', /Code tracking\s*verified/.test(ov))
    for (const [tab, body] of [['people', 'prospectsBody'], ['comms', 'outreachBody'], ['people', 'affiliatesBody'], ['share', 'shareBody'], ['payouts', 'payoutsBody']]) {
      if (tab === 'comms') await openPlace(page, 'comms');
      else if (body === 'prospectsBody') { await openPlace(page, 'records'); await page.click('#placeBack [data-act="go-tab"]'); await toFindCreators(page); } else if (body === 'affiliatesBody') await toClassic(page, 'affiliates'); else await page.click(`#tabs [data-tab="${tab}"]`);
      await page.waitForFunction((b) => !!document.querySelector(`#${b} .bcn-card, #${b} .af-surface`), body, { timeout: 5000 });
    }
    // ── Affiliates: a code the person's own AI creates in Shopify ─────────
    await closeDialog(page);
    await page.click('#tabs [data-tab="people"]');
    R.ok('Affiliates says links wait for a store address', !!(await page.$('#affiliatesBody #storeNeeded')));
    await openRecords(page);
    if (process.env.RECORDS_SHOT) { await page.setViewportSize({ width: 1280, height: 1000 }); await (await page.$('#recordsBody')).screenshot({ path: process.env.RECORDS_SHOT }); }
    R.ok('no fold-outs on Records either', !(await page.$('#recordsBody details')));
    R.ok('Records has no code, link or add-creator forms', !(await page.$('#recordsBody #cCode, #recordsBody #lDest, #recordsBody #mpName, #recordsBody #impFile')));
    R.ok('Setup has no team or status boxes', !(await page.$('#programBody #managersCard')));
    await openCodeTool(page);
    R.has(await text(page, '#afDialogBody'), 'Connect your AI', 'with no AI that can make codes, the code form offers to connect one');
    // An info hover is markup, never text: a label that escaped it would show
    // the tag itself (caught in review 2026-11-20).
    R.not(await text(page, '#afDialogBody'), 'af-info', 'the hover hints render as marks, not as markup');
    R.ok('and the hint is there to hover', !!(await page.$('#afDialogBody .af-info[title]')));
    R.eq(await page.inputValue('#cPct'), '10', 'percent off defaults to 10');
    R.eq(await page.inputValue('#cHow'), 'ai', 'new codes default to SILO making them in Shopify');
    await page.fill('#cCode', 'pat15');
    await page.selectOption('#cHow', 'ai');
    await page.fill('#cPct', '');
    await page.click('#afDialogBody [data-act="code-add"]');
    await page.waitForFunction(() => !document.getElementById('status').hidden, null, { timeout: 5000 });
    R.has(await text(page, '#status'), 'percent off', 'a code for the AI needs the percent off');
    await page.fill('#cPct', '15');
    await page.click('#afDialogBody [data-act="code-add"]');
    await page.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_codes' && q._op === 'insert'), null, { timeout: 5000 });
    const codeRow = await page.evaluate(() => { const r = window.__QUERIES__.filter((q) => q.table === 'affiliate_codes' && q._op === 'insert').pop().rows; return Array.isArray(r) ? r[0] : r; });
    R.eq(codeRow?.status, 'pending', 'a code for the AI waits for Shopify');
    R.eq(codeRow?.discount_percent, 15);
    await closeDialog(page);
    await openPlace(page, 'comms');
    // Outreach is ONE list now (Blake 2026-12-02: shortlist vs approval
    // queue vs outreach vs approved were four touchpoints for two decisions).
    // Everything still waiting on a send is on To send, whatever state the
    // row is in; the template and SILO's own emails moved to the menu.
    R.ok('exactly one thing is shown', (await page.$$('#outreachBody .af-surface, #outreachBody .bcn-card')).length === 1);
    R.ok('there is no approval queue to pass through', !(await page.$('#outreachBody [data-act="comms-tab"][data-k="approve"]')));
    R.ok('and no separate email and DM queues', !(await page.$('#outreachBody [data-act="comms-tab"][data-k="email"], #outreachBody [data-act="comms-tab"][data-k="dm"], #outreachBody [data-act="comms-tab"][data-k="sent"]')));
    R.ok('the template is one press away, in the overflow menu', !!(await page.$('#outreachBody [data-act="comms-more"]')));
    if (process.env.OUTREACH_SHOT) { await page.setViewportSize({ width: 1280, height: 900 }); await (await page.$('#outreachBody')).screenshot({ path: process.env.OUTREACH_SHOT }); }
    // Outreach is a LINE now, not a list of lists (Blake 2026-12-11). With
    // nobody in it, the one thing on screen is the step that fills it.
    R.ok('with nobody waiting, Outreach says so and offers the step that fills it',
      !!(await page.$('#outreachBody [data-act="go-tab"][data-t="prospects"]')));
    // The AI hand-off and every bulk control moved WITH the list.
    await toQueue(page);
    const ob = await text(page, '#outreachBody');
    R.has(ob, 'Let your AI send these from your email', 'the handoff says what it does, in plain words');
    R.not(ob, 'MCP client', 'and not in the words of the protocol behind it');
    R.ok('Connect your AI is the primary action', !!(await page.$('#outreachBody a.bcn-btn--primary[href="../settings-connect-ai.html"]')));
    await commsChip(page, 'lane');
    // The overflow menu holds the CSV and whichever secondary views this
    // program has; it never offers one that is not there.
    await page.click('#outreachBody [data-act="comms-more"]');
    await page.waitForFunction(() => /Export everything waiting as CSV/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
    const menuKeys = await page.$$eval('#afDialogBody [data-act="comms-tab"]', (n) => n.map((e) => e.dataset.k));
    R.ok('the menu offers only views this program has', menuKeys.every((k) => ['queue', 'template', 'notices'].includes(k)));
    R.ok('and the full list is one of them', menuKeys.includes('queue'));
    if (menuKeys.includes('notices')) {
      await page.click('#afDialogBody [data-act="comms-tab"][data-k="notices"]');
      await page.waitForFunction(() => !document.getElementById('afDialog')?.open, null, { timeout: 5000 });
      R.ok('a view opened from the menu closes it behind itself', true);
    }
    await closeDialog(page);
    await commsChip(page, 'lane');
    await closeDialog(page);
    await toDiscovery(page);
    await toTiles(page);
    const pr = await text(page, '#prospectsBody');
    R.has(pr, 'Trail running every week', 'a prospect shows the search result it came from');
    // The past-customer badge (20261123210000): one pill, and only on a
    // creator the database matched. The numbers are the hover, not the row.
    R.has(pr, 'Past customer', 'a creator who has already bought is badged');
    R.eq((await page.$$('#prospectsBody .bcn-pill[title*="Check before you write to them"]')).length, 1,
      'exactly one badge for the two creators on the list, so a creator who never bought carries none');
    R.has(await page.getAttribute('#prospectsBody .bcn-pill[title*="Check before you write to them"]', 'title'),
      '2 orders', 'the order count is on hover only');
    R.has(await page.getAttribute('#prospectsBody .bcn-pill[title*="Check before you write to them"]', 'title'),
      'last 2026-07-20', 'with the last order day');
    // Creator photo: shown over the initials when research found one; a photo
    // that no longer loads is removed so the initials show again.
    const photoLoaded = (sel) => page.waitForFunction((q) => { const i = document.querySelector(q); return !!i && i.complete && i.naturalWidth > 0; }, sel, { timeout: 5000 }).then(() => true, () => false);
    R.ok('a prospect card shows the researched photo', await photoLoaded('#prospectsBody .af-catalog-thumb img.af-avatar-photo[src="https://photos.invalid/samruns.png"]'));
    R.ok('the photo has no referrer', (await page.getAttribute('#prospectsBody img.af-avatar-photo', 'referrerpolicy').catch(() => null)) === 'no-referrer');
    const broken = await page.evaluate(() => new Promise((done) => {
      const thumb = document.querySelector('#prospectsBody .af-catalog-thumb');
      const img = document.createElement('img'); img.className = 'af-avatar-photo'; img.src = 'https://photos.invalid/expired.png';
      thumb.appendChild(img);
      setTimeout(() => done({ gone: !thumb.contains(img), initials: (thumb.textContent || '').trim() }), 1500);
    }));
    R.ok('an expired photo is removed so the initials show', broken.gone && broken.initials.length > 0);
    await closeDialog(page);
    await toAffiliates(page);
    await toTiles(page, '#affiliatesBody');
    R.ok('an affiliate card shows the photo of the prospect they came from', await photoLoaded('#affiliatesBody .af-catalog-thumb img.af-avatar-photo[src="https://photos.invalid/samruns.png"]'));
    // View as rep (Blake 2026-11-24): their own portal, read-only, in a new
    // tab, through a preview link whose raw token only the tab ever sees.
    {
      let opened = null;
      const onPortal = (route) => { opened = route.request().url(); return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>portal</title>' }); };
      await suite.context.route('**/v2/affiliates/portal.html?*', onPortal);
      R.ok('a signed-up affiliate offers View as rep', await affHas(page, `[data-act="view-as-rep"][data-id="${AFF}"]`));
      // The test server is plain http, where browsers withhold crypto.subtle:
      // a real SHA-256 from Node stands in, so the hash can be checked.
      await page.exposeFunction('__sha256Bytes', (bytes) => [...require('crypto').createHash('sha256').update(Buffer.from(bytes)).digest()]).catch(() => {});
      await page.evaluate(() => { if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', { configurable: true, value: { digest: async (_a, buf) => new Uint8Array(await window.__sha256Bytes([...new Uint8Array(buf)])).buffer } }); });
      const popup = suite.context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
      await affClick(page, `[data-act="view-as-rep"][data-id="${AFF}"]`).catch(() => {});
      const tab = await popup;
      await page.waitForFunction(() => /Read-only, for one hour/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      for (let i = 0; i < 25 && !opened; i += 1) await page.waitForTimeout(100);
      const call = await page.evaluate(() => window.__QUERIES__.find((q) => q.table === 'rpc:affiliate_issue_preview_token')?.args || null);
      const u = opened ? new URL(opened) : null;
      const raw = u?.searchParams.get('t') || '';
      const hashed = require('crypto').createHash('sha256').update(raw).digest('hex');
      R.ok('it asks the database for a preview of that affiliate', call?.p_affiliate_id === AFF && /^[0-9a-f]{64}$/.test(call?.p_token_hash || ''));
      R.ok('and opens their portal in preview mode with the raw link', u?.pathname.endsWith('/v2/affiliates/portal.html') && u.searchParams.get('view') === 'rep' && /^[A-Za-z0-9_-]{43}$/.test(raw));
      R.ok('the database is sent only the hash of that link', hashed === call?.p_token_hash && !JSON.stringify(call).includes(raw));
      R.ok('it does not touch the rep\'s own portal link', !(await page.evaluate(() => (window.__INVOKES__ || []).some((x) => x?.body?.action === 'portal_link'))));
      if (tab) await tab.close().catch(() => {});
      await suite.context.unroute('**/v2/affiliates/portal.html?*', onPortal);
    }
    // One list at a time: the sub-tab that is not picked is really gone.
    {
      // View as rep came out of the row's More menu, which may still be open.
      await closeDialog(page);
      const onAff = await peopleSubVisible(page);
      R.ok('the Affiliates sub-tab shows affiliates and not the creators list', onAff.aff && !onAff.pros);
      await toClassic(page, 'discovery');
      const onDisc = await peopleSubVisible(page);
      R.ok('and Discovery shows creators and not the affiliates list', onDisc.pros && !onDisc.aff);
      await toClassic(page, 'affiliates');
    }
    // A card whose whole body is an empty state is not a card: it is a
    // heading over nothing. `card()` drops it, so a program that has never
    // run discovery sees the creators list and no "Recent runs" shell.
    {
      const noruns = { ...tables, affiliate_discovery_runs: [] };
      const nr = await suite.open('/v2/affiliates/index.html', noruns, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      await openRecords(nr);
      await recTab(nr, 'recruiting');
      const rb = await text(nr, '#recordsBody');
      R.not(rb, 'Recent runs', 'a card with nothing in it is left out, not shown empty');
      R.has(rb, 'Do-not-contact list', 'while a card that has a body of its own stays');
      await nr.close();
    }
    // Tiles or List: the list is a table that keeps the photos, and the choice sticks.
    await toDiscovery(page);
    await page.click('#prospectsBody [data-act="view-set"][data-v="list"]');
    R.ok('List shows creators as a table', !!(await page.$('#prospectsBody table.bcn-table')) && !(await page.$('#prospectsBody .af-item--catalog')));
    R.ok('with their photo in each row', await photoLoaded('#prospectsBody table.bcn-table .af-list-thumb img.af-avatar-photo'));
    R.ok('and the select boxes and actions', !!(await page.$('#prospectsBody table.bcn-table [data-act="prospect-pick"]')) && !!(await page.$('#prospectsBody table.bcn-table [data-act="prospect-status"]')));
    R.ok('the past-customer badge is in the list view too, beside the status', !!(await page.$('#prospectsBody table.bcn-table .bcn-pill[title*="Check before you write to them"]')));
    // Affiliate avatars are lazy-loaded; check the shared choice in the visible tab.
    await toAffiliates(page);
    R.ok('affiliates follow the same choice, photo included', !!(await page.$('#affiliatesBody table.bcn-table .af-list-thumb')) && await photoLoaded('#affiliatesBody table.bcn-table img.af-avatar-photo[src="https://photos.invalid/samruns.png"]'));
    R.eq(await page.evaluate(() => localStorage.getItem('silo.affiliates.view')), 'list', 'the choice is remembered');
    await page.evaluate(() => localStorage.setItem('silo.affiliates.view', 'tiles'));
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('#tabs [data-tab="people"]'), null, { timeout: 5000 });
    await toDiscovery(page);
    R.ok('a saved Tiles choice is still Tiles after a reload', !!(await page.$('#prospectsBody .af-item--catalog')));
    await page.evaluate(() => localStorage.setItem('silo.affiliates.view', 'list'));
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('#tabs [data-tab="people"]'), null, { timeout: 5000 });
    if (process.env.LIST_SHOT) { await page.setViewportSize({ width: 1280, height: 1000 }); await (await page.$('#prospectsBody')).screenshot({ path: process.env.LIST_SHOT }); await (await page.$('#affiliatesBody')).screenshot({ path: process.env.LIST_SHOT.replace('.png', '-aff.png') }); }
    await toAffiliates(page);
    await page.click('#affiliatesBody [data-act="view-set"][data-v="tiles"]');
    R.ok('Tiles brings the cards back', !!(await page.$('#prospectsBody .af-item--catalog')) && !(await page.$('#prospectsBody table.bcn-table')));
    await closeDialog(page);
    await page.click('#tabs [data-tab="people"]');
    R.not(pr, '$0.0020', 'discovery cost is not shown to the company');
    R.not(pr, 'GitHub Actions', 'discovery copy names no internal tooling');
    R.not(pr, 'Saved Google searches', 'there are no saved searches to manage: a run searches what was typed');
    R.ok('no saved-search form', !(await page.$('#srcQuery')) && !(await page.$('[data-act="source-add"]')));
    await openFind(page);
    R.ok('there is one search button, not two', !(await page.$('#prospectsBody [data-act="discovery-run"]')) && !!(await page.$('#prospectsBody [data-act="research-run"]')));
    R.ok('a manager can approve a prospect', await page.$('#prospectsBody [data-act="prospect-status"][data-s="approved"]'))
    R.has(await text(page, '#prospectsBody'), '12,400', 'a follower count a page stated is shown');
    R.ok('the follower count links to where it was stated', await page.$('#prospectsBody a[href="https://www.youtube.com/@samruns"]'));
    const card1 = await text(page, '#prospectsBody');
    R.has(card1, '2.0%', 'measured engagement is shown');
    R.has(card1, '4,000 avg views', 'with average views');
    R.has(card1, 'Links: shoe.example', 'and the brands they link');
    R.has(card1, '2 of 12 recent videos sponsored', 'and how many recent videos were sponsored');
    R.ok('other profiles the channel links are links', !!(await page.$('#prospectsBody a[href="https://www.instagram.com/samruns"]')));
    // Find creators with AI: starts a background run and says so; the company is never sent.
    await toDiscovery(page);
    // Before it runs, the last search still says how it ended (Blake
    // 2026-12-01), so the answer does not live only in a message that fades.
    R.has(await text(page, '#prospectsBody'), 'Last search: 1 new creator.', 'the last search keeps its result on the list');
    await openFind(page);
    await page.fill('#rsFocus', 'trail running moms');
    await page.click('#prospectsBody [data-act="research-run"]');
    await page.waitForFunction(() => /Searching/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 });
    const rc = researchCalls.filter((c) => c.action === 'research');
    R.ok('research asks for this program with the focus, never a company', rc.length === 1 && rc[0].program_id === PROG && rc[0].focus === 'trail running moms' && !('company_entity_id' in rc[0]));
    // A running search is unmistakable: its own module, a bar that moves, and
    // seconds that tick, so nobody reads the wait as a broken page.
    await page.waitForSelector('#prospectsBody #dFindLive', { timeout: 5000 });
    const live = await text(page, '#dFindLive');
    R.has(live, 'Finding creators', 'the running search names itself');
    R.has(live, 'so far', 'and says how long it has been going');
    R.ok('the bar says "working", it does not claim a percentage', !!(await page.$('#dFindLive .af-wait-meter i')) && !/%/.test(live));
    R.ok('Find is disabled while the search runs', await page.evaluate(() => !!document.querySelector('#prospectsBody [data-act="research-run"]')?.disabled));
    const t1 = await page.evaluate(() => document.getElementById('dFindElapsed')?.textContent);
    await page.waitForFunction((was) => document.getElementById('dFindElapsed')?.textContent !== was, t1, { timeout: 6000 });
    R.ok('the seconds tick while it runs', true);
    if (process.env.FIND_LIVE_SHOT) {
      await page.setViewportSize({ width: 1280, height: 1000 });
      await (await page.$('#prospectsBody')).screenshot({ path: process.env.FIND_LIVE_SHOT });
    }
    // Recently found: a search that ran in the background (nightly, another
    // tab) otherwise lands silently (Blake 2026-12-01). A person who has
    // looked before gets a chip with the count and a New pill on each row.
    {
      const seenKey = await page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('silo.affiliates.discoveryseen.')));
      R.ok('looking at Discovery marks when you looked, per person and company', !!seenKey && seenKey.split('.').length === 5);
      await page.evaluate((k) => localStorage.setItem(k, '1'), seenKey);
      const back = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      await toDiscovery(back);
      R.ok('creators found since you last looked get their own chip', !!(await back.$('#prospectsBody [data-act="prospect-filter"][data-f="recent"]')));
      const bodyNew = await text(back, '#prospectsBody');
      R.has(bodyNew, 'Recently found', 'and it says so in words');
      R.has(bodyNew, 'New', 'and each of them is marked New on the list');
      await back.click('#prospectsBody [data-act="prospect-filter"][data-f="recent"]');
      await back.waitForTimeout(200);
      R.ok('the chip shows those creators and nothing else', (await back.$$('#prospectsBody .af-item')).length > 0);
      if (process.env.RECENT_SHOT) {
        await back.setViewportSize({ width: 1280, height: 900 });
        await (await back.$('#prospectsBody')).screenshot({ path: process.env.RECENT_SHOT });
      }
      // A browser that has never looked starts clean, rather than calling
      // every creator on the list new.
      await back.evaluate((k) => localStorage.setItem(k, ''), seenKey);
      const fresh = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      await toDiscovery(fresh);
      R.not(await text(fresh, '#prospectsBody'), 'Recently found', 'a first visit marks nothing new');
      await fresh.close();
      await back.close();
    }
    // Import a list: the file is parsed in the page and sent as rows.
    await openAddCreators(page);
    await page.setInputFiles('#impFile', { name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from('name,url,followers,minor\r\n"Ann, Runs",https://www.tiktok.com/@annruns,41.2K,FALSE\r\nKid,https://www.tiktok.com/@kid,10,TRUE\r\n') });
    await page.click('#afDialogBody [data-act="import-run"]');
    await page.waitForFunction(() => /Imported/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 });
    const imp = researchCalls.find((c) => c.action === 'import');
    R.ok('the import sends parsed rows', imp && imp.rows.length === 2 && imp.rows[0].name === 'Ann, Runs' && imp.rows[0].url === 'https://www.tiktok.com/@annruns');
    R.has(await text(page, '#status'), '1 skipped as likely minors', 'the import says what it skipped');
    // Photos refresh on their own: no button, one background call per visit.
    const ph = researchCalls.filter((c) => c.action === 'refresh_photos');
    const stc = researchCalls.filter((c) => c.action === 'refresh_stats');
    R.ok(`YouTube stats refresh without a button, once, for this program only (${stc.length})`, stc.length === 1 && stc[0].program_id === PROG && !('company_entity_id' in stc[0]));
    R.ok('creators who all have photos ask for no photo refresh', ph.length === 0);
    const again = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    await again.waitForTimeout(1500);
    R.ok('a second visit within 12 hours does not refresh again', researchCalls.filter((c) => c.action === 'refresh_stats').length === 1);
    await again.close();
    R.ok('there is no Refresh photos or Refresh stats button', !(await page.$('[data-act="photos-refresh"], [data-act="stats-refresh"]')));
    await openRecords(page);
    await recTab(page, 'orders');
    if (process.env.RECORDS_SHOT) { await page.setViewportSize({ width: 1280, height: 800 }); await (await page.$('#recordsBody')).screenshot({ path: process.env.RECORDS_SHOT.replace('.png', '-orders.png') }); }
    const cm = await page.evaluate(() => [...document.querySelectorAll('#recordsBody .bcn-card')].find((c) => c.querySelector('h2')?.textContent === 'Orders')?.textContent || '');
    R.has(cm, 'refunds not measured', 'an unmeasured order says why');
    R.has(cm, '—', 'an unknown base renders as a dash');
    R.not(cm, '$0.00', 'an unknown base is never shown as $0');
    await closeDialog(page);
    await page.click('#tabs [data-tab="payouts"]');
    // Money opens with the flow from the store to the payout (Blake 2026-11-17: visuals, logos).
    const flow = await page.$$eval('#payoutsBody .af-flow .af-flow-lab', (l) => l.map((x) => x.textContent));
    R.eq(flow, ['Sales from codes', 'Commission earned', 'Owed now', 'Paid by hand'], 'Money opens with the flow: sales, earned, owed, paid');
    R.ok('the sales stage carries the Shopify mark', !!(await page.$('#payoutsBody .af-flow-step:first-child use[href$="#icon-shopify"]')));
    R.ok('and the old bar chart is gone', !(await page.$('#payoutsBody .af-ov-chart')));
    if (process.env.MONEY_SHOT) { await page.setViewportSize({ width: 1280, height: 1000 }); await (await page.$('#payoutsBody')).screenshot({ path: process.env.MONEY_SHOT }); }
    // Ready to pay is a table now (2026-11-25); the meter and the face stay.
    R.ok('each affiliate owed shows a paid-of-earned meter', !!(await page.$('#payoutsBody table.bcn-table .af-pay-meter')));
    R.ok('ready-to-pay rows carry the affiliate photo or initials', !!(await page.$('#payoutsBody table.bcn-table .af-list-thumb')));
    // ── Share tab: the brand picks what affiliates see ──────────────────
    R.not(await text(page, '#outreachBody'), 'Pick what to share', 'sharing is not on Outreach');
    await closeDialog(page);
    // The picker searches THIS program's store's own product list (Blake
    // 2026-11-20): a code is made in that store, against the handle that store
    // uses, and the same product is named differently from store to store.
    {
      const twoShops = { ...tables,
        affiliate_programs: [{ ...tables.affiliate_programs[0], shop_domains: ['brand-a.myshopify.com'] }],
        products_master: [
          // The company-wide list calls the hat `trail-hat-classic`, which is
          // brand-a's own handle; the jacket belongs to another store.
          { company_entity_id: CO, product_title: 'Trail Hat Classic', product_type: 'Hat', image_url: 'https://photos.invalid/hat.png', shopify_handle: 'trail-hat' },
          { company_entity_id: CO, product_title: 'Trail Jacket', product_type: 'Coat', image_url: null, shopify_handle: 'trail-jacket' }],
        shopify_product_skus: [
          { company_entity_id: CO, shop_domain: 'brand-a.myshopify.com', product_handle: 'trail-hat-classic', product_title: 'Trail Hat Classic', shopify_status: 'active' },
          { company_entity_id: CO, shop_domain: 'brand-a.myshopify.com', product_handle: 'trail-hat-classic', product_title: 'Trail Hat Classic', shopify_status: 'active' },
          { company_entity_id: CO, shop_domain: 'brand-a.myshopify.com', product_handle: 'trail-cap-draft', product_title: 'Trail Cap', shopify_status: 'draft' },
          { company_entity_id: CO, shop_domain: 'brand-b.myshopify.com', product_handle: 'trail-jacket', product_title: 'Trail Jacket', shopify_status: 'active' }] };
      const st = await suite.open('/v2/affiliates/index.html', twoShops, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      st.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(st);
      await st.click('#tabs [data-tab="share"]');
      await st.waitForSelector('#shareBody [data-act="share-tab"][data-k="products"]', { timeout: 5000 });
      await st.click('#shareBody [data-act="share-tab"][data-k="products"]');
      await st.fill('#prodQ', 'Trail');
      await st.click('[data-act="prod-search"]');
      await st.waitForFunction(() => /Trail Hat Classic/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      const sb = await text(st, '#shareBody');
      R.has(sb, 'Trail Hat Classic', 'the store’s own name for the product is what is offered');
      R.not(sb, 'Trail Jacket', 'a product this store does not sell is not offered');
      R.not(sb, 'Trail Cap', 'a draft product is not offered: its page is not public');
      // The handle is the thing that differs between stores, so the picture
      // has to come off the title when the handles do not line up.
      R.ok('a result carries its picture even when the company list files it under another handle',
        await st.evaluate(() => [...document.querySelectorAll('#shareBody img')].some((i) => /hat\.png/.test(i.getAttribute('src') || ''))));
      // Nothing by that name here is an answer, not a failed search: it says
      // where the company's other matches are, and why they are not offered.
      await st.fill('#prodQ', 'Jacket');
      await st.click('[data-act="prod-search"]');
      await st.waitForFunction(() => /other stores/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      const only = await text(st, '#shareBody');
      R.not(only, 'Trail Jacket', 'a product only another store sells is not offered');
      R.has(only, 'Nothing by that name in brand-a', 'the store is named, not left as "this store"');
      R.has(only, 'named differently from store to store', 'and the reason is given, since the company does sell it');
      await st.close();
      // A store the catalog sync has not read yet filters nothing, because
      // absence of rows there is not evidence the shop sells nothing.
      const unread = { ...twoShops,
        affiliate_programs: [{ ...tables.affiliate_programs[0], shop_domains: ['brand-c.myshopify.com'] }] };
      const un = await suite.open('/v2/affiliates/index.html', unread, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      un.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(un);
      await un.click('#tabs [data-tab="share"]');
      await un.waitForSelector('#shareBody [data-act="share-tab"][data-k="products"]', { timeout: 5000 });
      await un.click('#shareBody [data-act="share-tab"][data-k="products"]');
      await un.fill('#prodQ', 'Trail');
      await un.click('[data-act="prod-search"]');
      await un.waitForFunction(() => /Trail Jacket/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      R.not(await text(un, '#shareBody'), 'other stores', 'an unread store filters nothing and claims nothing');
      await un.close();
    }
    await page.click('#tabs [data-tab="share"]');
    await page.waitForFunction(() => /Trail Hat/.test(document.getElementById('shareBody').textContent), null, { timeout: 5000 });
    R.has(await text(page, '#shareBody'), 'What your affiliates see', 'Share opens on what is already shared');
    R.not(await text(page, '#shareBody'), 'Spring Drop', 'one list at a time: launches wait behind their own chip');
    await page.click('#shareBody [data-act="share-tab"][data-k="ads"]');
    await page.waitForFunction(() => /Mud season/.test(document.getElementById('shareBody').textContent), null, { timeout: 5000 });
    const sb = await text(page, '#shareBody');
    R.has(sb, 'Mud season', 'recent ads can be shared');
    R.not(sb, 'All releases', 'a catalog template image is not offered as an ad');
    R.not(sb, 'Text only', 'an ad with no picture is not offered');
    R.ok('each recent ad shows its picture', await page.evaluate((p) => [...document.querySelectorAll('#shareBody img')].some((i) => i.getAttribute('src') === 'https://fixture.local/signed/' + p), AD_IMG));
    R.ok('with several Shopify stores and no store address, Studio asks for the address', !!(await page.$('#shareBody #storeNeeded')));
    R.ok('before 20261117030000 there is no store picker', !(await page.$('#programBody .pStore')));
    await page.click('#shareBody [data-act="share-tab"][data-k="launches"]');
    await page.waitForFunction(() => /Spring Drop/.test(document.getElementById('shareBody').textContent), null, { timeout: 5000 });
    await page.click('#shareBody [data-act="feed-add"][data-kind="launch"]');
    await page.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_feed_items' && q._op === 'upsert'), null, { timeout: 5000 });
    const shared = await page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_feed_items' && q._op === 'upsert').pop().rows);
    const row = Array.isArray(shared) ? shared[0] : shared;
    R.eq(row?.kind, 'launch');
    R.eq(row?.product_path, '/collections/spring', 'a launch shares its store page as a path, never another site');
    R.eq(row?.event_on, '2099-03-01');
    R.ok('only the snapshot fields are shared', row && Object.keys(row).sort().join() === 'company_entity_id,event_on,image_url,kind,note,product_path,program_id,source_id,title');
    await page.waitForFunction(() => document.querySelector('#shareBody [data-act="share-tab"][data-k="launches"][aria-selected="true"]'), null, { timeout: 5000 });
    await page.click('#shareBody [data-act="share-tab"][data-k="ads"]');
    await page.waitForFunction(() => document.querySelector('#shareBody [data-act="feed-add"][data-kind="ad"]'), null, { timeout: 5000 });
    await page.click('#shareBody [data-act="feed-add"][data-kind="ad"]');
    await page.waitForFunction(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_feed_items' && q._op === 'upsert').length >= 2, null, { timeout: 5000 });
    const adRow = await page.evaluate(() => { const r = window.__QUERIES__.filter((q) => q.table === 'affiliate_feed_items' && q._op === 'upsert').pop().rows; return Array.isArray(r) ? r[0] : r; });
    const ups = await page.evaluate(() => window.__UPLOADS__ || []);
    R.ok('sharing an ad publishes exactly its picture to the public feed bucket', ups.some((u) => u.bucket === 'affiliate-feed-images' && u.path === `test-company/${'ab12'.repeat(16)}.jpg`));
    R.eq(adRow?.image_url, `about:blank#test-company/${'ab12'.repeat(16)}.jpg`, 'and the shared ad carries that public picture');
    R.eq(adRow?.note, 'Grip that holds.', 'with its copy, to repost');
    R.eq(adRow?.product_path, '/products/mud-shoe');
    await closeDialog(page);
    await page.click('#tabs [data-tab="program"]');
    if (process.env.SETUP_SHOT) { await page.setViewportSize({ width: 1280, height: 1200 }); await (await page.$('#programBody')).screenshot({ path: process.env.SETUP_SHOT }); }
    // The link is a button to copy and one to open, not a line of text to
    // select by hand.
    R.ok('an open program offers its application link to copy', (await page.evaluate(() => document.querySelector('#programBody [data-act="copy-text"]')?.dataset.t || '')).endsWith('/v2/affiliates/apply.html?c=test-company&p=creators'));
    R.ok('and a button that opens it', !!(await page.$('#programBody a.bcn-btn[href*="/v2/affiliates/apply.html?c=test-company"]')));
    R.ok('before the loop migration, settings has no automatic-code field (saving still works)', !(await page.$('#pAutoPct')));
    R.ok('before 20261111020000, settings has no outreach message box (saving still works)', !(await page.$('#pOutBody')));
    await page.close();

    ran.push(0); }
    if (part === 1) {
    // ── onboarding invites: added by hand or applied => emailed ─────────
    {
      const inviteTables = { ...tables, affiliate_prospects: [
        ...tables.affiliate_prospects,
        { id: 'p-app', company_entity_id: CO, program_id: PROG, display_name: 'Ana Applies', platform: 'instagram', handle: '@ana', profile_url: 'https://www.instagram.com/ana', contact_email: 'ana@creator.invalid', source: 'applied', collected_at: now, evidence: { pitch: 'I run trails' }, status: 'new' },
        { id: 'p-app2', company_entity_id: CO, program_id: PROG, display_name: 'Bo Bounce', platform: 'instagram', handle: '@bo', profile_url: 'https://www.instagram.com/bo', contact_email: 'bo@creator.invalid', source: 'applied', collected_at: now, evidence: {}, status: 'rejected' },
        { id: 'p-srch', company_entity_id: CO, program_id: PROG, display_name: 'Sky Search', platform: 'tiktok', handle: '@sky', profile_url: 'https://www.tiktok.com/@sky', contact_email: null, source: 'serp', collected_at: now, evidence: {}, status: 'new' },
        { id: 'p-man', company_entity_id: CO, program_id: PROG, display_name: 'Quin Hand', platform: 'tiktok', handle: '@quin', profile_url: 'https://www.tiktok.com/@quin', contact_email: 'quin@creator.invalid', source: 'manual', collected_at: now, evidence: {}, status: 'invited' },
        { id: 'p-appr', company_entity_id: CO, program_id: PROG, display_name: 'Ray Ready', platform: 'tiktok', handle: '@ray', profile_url: 'https://www.tiktok.com/@ray', contact_email: 'ray@creator.invalid', source: 'serp', collected_at: now, evidence: {}, status: 'approved' },
      ] };
      const inv = await suite.open('/v2/affiliates/index.html', inviteTables, { ready, rpc: { can_manage_affiliate_programs: true } });
      inv.on('pageerror', (e) => errors.push(e.message));
      const inviteCalls = []; let mailOk = true;
      await inv.context().route('**/functions/v1/affiliate-invite', (route) => {
        const body = JSON.parse(route.request().postData() || '{}'); inviteCalls.push(body);
        const out = mailOk ? { emailed: true, email: 'sent' } : { emailed: false, email: 'not_sent', reason: 'The mail provider refused it' };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ affiliate_id: 'a-new', signup_url: `https://app.test/v2/affiliates/join.html?t=${body.prospect_id}`, expires_at: '2026-12-01T00:00:00Z', ...out }) });
      });
      await closeDialog(inv);
      await openPlace(inv, 'comms');
      // An applicant is a card in the line itself now, at the front of it:
      // they are waiting on a person, not on a send.
      await inv.waitForFunction(() => !!document.querySelector('#outreachBody [data-act="prospect-status"][data-id="p-app"]'), null, { timeout: 5000 });
      await inv.click('#outreachBody [data-act="prospect-status"][data-s="approved"][data-id="p-app"]');
      await inv.waitForFunction(() => /Invite emailed/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('approving an applicant emails their invite', inviteCalls.some((c) => c.action === 'signup_link' && c.prospect_id === 'p-app' && c.email === true && !('company_entity_id' in c)));
      R.has(await text(inv, '#status'), 'Invite emailed to ana@creator.invalid');
      R.ok('approving an applicant drafts no outreach message', !(await inv.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'))));
      await closeDialog(inv);
      await toDiscovery(inv);
      await inv.waitForSelector('#prospectsBody [data-act="prospect-status"][data-s="approved"][data-id="p1"]', { timeout: 5000 });
      await inv.click('#prospectsBody [data-act="prospect-status"][data-s="approved"][data-id="p1"]');
      await inv.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 }).catch(() => {});
      R.ok('a creator a search found is not emailed on approval', !inviteCalls.some((c) => c.prospect_id === 'p1'));
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]');
      await openProspectMore(inv, 'p-man');
      await inv.waitForFunction(() => !!document.querySelector('[data-act="invite-send"][data-id="p-man"]'), null, { timeout: 5000 }).catch(() => {});
      R.has(await text(inv, '[data-act="invite-send"][data-id="p-man"]'), 'Resend invite', 'an invited person added by hand can be sent the invite again');
      await closeDialog(inv);
      // One button and one Signal cell must still tell a shortlisted person
      // apart from one already invited, and must offer the next step rather
      // than the rejection (review of #1395).
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-filter"][data-f="approved"]');
      await inv.click('#prospectsBody [data-act="view-set"][data-v="list"]');
      await inv.waitForFunction(() => document.querySelector('#prospectsBody [data-act="prospect-filter"][data-f="approved"]')?.getAttribute('aria-checked') === 'true'
        && !!document.querySelector('#prospectsBody [data-act="prospect-more"][data-id="p-appr"]'), null, { timeout: 5000 });
      const shortRows = await inv.evaluate(() => ['p-appr', 'p-man'].map((id) => {
        const el = document.querySelector(`#prospectsBody [data-act="prospect-more"][data-id="${id}"]`)?.closest('tr, article');
        return { id, pills: [...(el?.querySelectorAll('.bcn-pill') || [])].map((b) => b.textContent.trim()), btns: [...(el?.querySelectorAll('button') || [])].map((b) => b.textContent.trim()) };
      }));
      const [apprRow, invRow] = shortRows;
      R.ok('an invited person reads as reaching out, like everybody mid-flow', invRow.pills.includes('reaching out'));
      R.ok('and does not repeat the state everybody in the group shares', !apprRow.pills.includes('approved'));
      R.ok('a row mid-flow offers the next step, not the rejection', !apprRow.btns.includes('Not a fit') && apprRow.btns.some((t) => /invite|message|Signup link/i.test(t)));
      await inv.click('#prospectsBody [data-act="prospect-filter"][data-f="new"]');
      await openProspectMore(inv, 'p1');
      R.ok('a creator a search found keeps the link to send yourself', !(await inv.$('[data-act="invite-send"][data-id="p1"]')));
      await closeDialog(inv);
      // Bulk: pick several, act once.
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-filter"][data-f="new"]');
      await inv.waitForFunction(() => !!document.querySelector('#prospectsBody [data-act="prospect-select-all"]'), null, { timeout: 5000 });
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-select-all"]');
      await inv.waitForFunction(() => /selected/.test(document.querySelector('#prospectsBody .af-bulk')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const nNew = await inv.$$eval('#prospectsBody [data-act="prospect-pick"]', (els) => els.length);
      R.has(await text(inv, '#prospectsBody .af-bulk'), `${nNew} selected`, 'Select all picks every prospect in the view');
      R.ok('every card is ticked', await inv.$$eval('#prospectsBody [data-act="prospect-pick"]', (els) => els.every((e) => e.checked)));
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-pick"]');
      R.has(await text(inv, '#prospectsBody .af-bulk'), `${nNew - 1} selected`, 'unticking one leaves the rest');
      const before = await inv.evaluate(() => window.__QUERIES__.length);
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-bulk"][data-s="rejected"]');
      await inv.waitForFunction(() => /Rejected/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const bulk = await inv.evaluate((b) => window.__QUERIES__.slice(b).filter((q) => q.table === 'affiliate_prospects' && q._op === 'update'), before);
      R.ok('one update rejects the selection', bulk.length === 1 && bulk[0].patch.status === 'rejected');
      R.ok('scoped to this company and the picked ids', JSON.stringify(bulk[0].filters).includes('company_entity_id') && JSON.stringify(bulk[0].filters).includes('"in"'));
      // Bulk approve when the mail is refused (HTTP 200, emailed:false): said, with the link.
      mailOk = false;
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]');
      await inv.waitForFunction(() => !!document.querySelector('#prospectsBody [data-act="prospect-pick"][data-id="p-app2"]'), null, { timeout: 5000 });
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-pick"][data-id="p-app2"]');
      await toDiscovery(inv);
      await inv.click('#prospectsBody [data-act="prospect-bulk"][data-s="approved"]');
      await inv.waitForFunction(() => /Approved/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.has(await text(inv, '#status'), '1 invite(s) not emailed', 'a refused invite in a bulk approval is reported, not counted as sent');
      const unsentBox = await text(inv, '#signupOut');
      R.has(unsentBox, 'Bo Bounce', 'naming who did not get it');
      R.has(unsentBox, 'The mail provider refused it', 'with the reason');
      R.has(unsentBox, 'join.html?t=p-app2', 'and the link to send by hand');
      mailOk = true;
      // Added by hand with an email: approved and invited at once.
      await openAddCreators(inv);
      await inv.fill('#mpName', 'Ned New'); await inv.fill('#mpHandle', '@ned'); await inv.fill('#mpEmail', 'ned@creator.invalid');
      // Typed the way people type (Blake 2026-11-18, source_url CHECK): a bare
      // profile domain and a word for where they were found.
      await inv.fill('#mpUrl', 'instagram.com/ned'); await inv.fill('#mpSource', 'Instagram');
      await inv.click('#afDialogBody [data-act="prospect-add"]');
      await inv.waitForFunction(() => /Added\./.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const added = await inv.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_prospects' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
      R.eq([added?.status, added?.source, added?.contact_email], ['approved', 'manual', 'ned@creator.invalid'], 'a person added by hand with an email is approved');
      R.eq([added?.profile_url, added?.source_url, added?.evidence?.found_via], ['https://instagram.com/ned', null, 'Instagram'], 'a bare domain gets https:// and a non-address "where found" is kept as a note, so the CHECK cannot refuse the save');
      R.ok('and emailed their invite', inviteCalls.some((c) => c.action === 'signup_link' && c.prospect_id === 'fixture-inserted-id' && c.email === true));
      R.has(await text(inv, '#status'), 'Invite emailed to ned@creator.invalid');
      // Added by hand when the mail is refused: the link shows beside the form.
      mailOk = false;
      await inv.fill('#mpName', 'Nia New'); await inv.fill('#mpHandle', '@nia'); await inv.fill('#mpEmail', 'nia@creator.invalid');
      await inv.click('#afDialogBody [data-act="prospect-add"]');
      await inv.waitForFunction(() => /not emailed/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('the fallback link is visible beside the form', await inv.evaluate(() => { const el = document.querySelector('#afDialogBody #mpOut'); return !!el && el.offsetParent !== null && /join\.html\?t=/.test(el.textContent); }));
      await inv.close();
    }

    // ── the loop: after 20261110180000 ────────────────────────────────────
    const loopTables = { ...tables,
      affiliate_programs: [{ ...tables.affiliate_programs[0], default_discount_percent: 10, outreach_subject: 'Ride with {brand}', outreach_body: 'Yo {name}! Join us: {signup_link}', shop_domains: null }],
      affiliates: [{ ...tables.affiliates[0], photo_url: 'https://photos.invalid/pat-own.png', photo_hidden: false }],
      affiliate_codes: [...tables.affiliate_codes, { id: 'c2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10-2', starts_on: '2026-11-10', ends_on: null, status: 'pending', discount_percent: 10 }],
      affiliate_payouts: [{ id: 'po-d', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'draft', amount_cents: 500, currency: 'USD', item_count: 1, created_at: now }] };
    const loop = await suite.open('/v2/affiliates/index.html', loopTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true },
      edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c2', code: 'PAT10-2', status: 'needs_scope' }] } } } });
    loop.on('pageerror', (e) => errors.push(e.message));
    await toProgram(loop);
    const todo = await text(loop, '#overviewBody');
    R.has(todo, 'code waiting to be made in Shopify', 'a waiting code is on the list');
    // SILO makes every code itself (Blake 2026-11-17): the To do offers that, no AI prompt.
    R.ok('with SILO making it, no AI prompt', !!(await loop.$('#overviewBody [data-act="code-make"]')) && !(await loop.$('#overviewBody [data-act="copy-codes-prompt"]')));
    // SILO makes it in Shopify itself; a store that has not granted it says how.
    await loop.click('#overviewBody [data-act="code-make"]');
    await loop.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'affiliate-invite'), null, { timeout: 5000 });
    const mk = await loop.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'affiliate-invite').pop().body);
    R.eq(mk.action, 'create_shopify_codes', 'Make in Shopify asks SILO to make the code');
    R.eq(mk.code_ids, ['c2'], 'only the codes that are waiting');
    await loop.waitForFunction(() => /reconnect Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
    R.ok('a store without the permission is told to reconnect', true);
    R.has(todo, 'payout to approve', 'a payout to approve is on the list for someone who may approve money');
    // Turning an affiliate back on makes their waiting code in Shopify at once.
    {
      const rs = await suite.open('/v2/affiliates/index.html', { ...loopTables, affiliates: [{ ...loopTables.affiliates[0], status: 'paused' }] },
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c2', code: 'PAT10-2', status: 'created' }] } } } });
      rs.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(rs);
      await toAffiliates(rs);
      await affClick(rs, '[data-act="affiliate-status"][data-s="active"]');
      // Two things, in order: the code that was paused goes back ON, then the
      // one still waiting is made (2026-12-02).
      await rs.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'create_shopify_codes'), null, { timeout: 5000 });
      const calls = await rs.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'affiliate-invite').map((c) => c.body));
      const back = calls.find((b) => b.action === 'set_shopify_codes_active');
      R.eq([back?.active, back?.code_ids], [true, ['c1']], 'resuming turns their live code back on in Shopify');
      R.eq(calls.find((b) => b.action === 'create_shopify_codes')?.code_ids, ['c2'], 'resuming an affiliate makes their waiting code');
      await rs.waitForFunction(() => /live in Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('and says it is live', true);
      await rs.close();
    }
    // Pausing an affiliate turns their code off at checkout too, and the same
    // goes for a ticked selection (Blake 2026-12-02).
    {
      const ps = await suite.open('/v2/affiliates/index.html', loopTables,
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c1', code: 'PAT10', status: 'paused' }] } } } });
      ps.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ps);
      await toAffiliates(ps);
      await affClick(ps, '[data-act="affiliate-status"][data-s="paused"]');
      await ps.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'set_shopify_codes_active'), null, { timeout: 5000 });
      const off = await ps.evaluate(() => window.__EDGE_CALLS__.find((c) => c.body?.action === 'set_shopify_codes_active').body);
      R.eq([off.active, off.code_ids], [false, ['c1']], 'pausing turns their live code off in Shopify');
      await ps.waitForFunction(() => /off in Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('and says so', true);
      await ps.close();
    }
    // The bulk bar: tick people, press Pause once.
    {
      // Two people: one active, one already paused. Pressing Pause on both
      // ticked must move only the active one -- somebody already there is
      // left as they are, never written over.
      const bulkTables = { ...loopTables,
        affiliates: [...loopTables.affiliates, { ...loopTables.affiliates[0], id: 'aff-2', display_name: 'Sam Pine', contact_email: 'sam@creator.invalid', status: 'paused', photo_url: null }] };
      const bs = await suite.open('/v2/affiliates/index.html', bulkTables,
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c1', code: 'PAT10', status: 'paused' }] } } } });
      bs.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(bs);
      await toAffiliates(bs);
      await bs.click('#affiliatesBody [data-act="aff-select-all"], .af-ctl [data-act="aff-select-all"]');
      await bs.waitForSelector('[data-act="aff-bulk-status"][data-s="paused"]', { timeout: 5000 });
      await bs.click('[data-act="aff-bulk-status"][data-s="paused"]');
      await bs.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'set_shopify_codes_active'), null, { timeout: 5000 });
      const bulk = await bs.evaluate(() => window.__EDGE_CALLS__.find((c) => c.body?.action === 'set_shopify_codes_active').body);
      R.eq([bulk.active, bulk.code_ids], [false, ['c1']], 'the bulk bar pauses the ticked people in one press');
      const moved = await bs.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliates' && q._op === 'update').pop());
      R.eq(moved?.patch?.status, 'paused', 'and the affiliates move first, in one statement');
      R.eq((moved?.filters || []).find((f) => f.op === 'in' && f.col === 'id')?.vals, [AFF], 'only the one who was active: nobody already paused is written over');
      await bs.close();
    }
    // Scheduling a pause and a resume for later days (20261203000000. Blake
    // 2026-12-02: "will need scheduled, can't be 'day of' type shit"). The
    // dates are written and NOTHING is switched now; they go straight into
    // Shopify as the code's own window, which is what makes the day exact
    // (Blake 2026-12-03), and the row says what is coming.
    {
      const sc = await suite.open('/v2/affiliates/index.html', loopTables,
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [] } } } });
      sc.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(sc);
      await toAffiliates(sc);
      await sc.click('#affiliatesBody [data-act="aff-select-all"], .af-ctl [data-act="aff-select-all"]');
      await sc.waitForSelector('[data-act="aff-schedule"]', { timeout: 5000 });
      await sc.click('[data-act="aff-schedule"]');
      await sc.waitForSelector('#schedPause', { timeout: 5000 });
      const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
      // A day already gone is refused before anything is written.
      await sc.evaluate((v) => { document.getElementById('schedPause').value = v; }, day(-1));
      await sc.click('[data-act="aff-schedule-save"]');
      await sc.waitForFunction(() => /today or a later day/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('a pause day already gone is refused', !(await sc.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'affiliates' && q._op === 'update'))));
      // A window that ends before it begins is refused too.
      await sc.evaluate(({ p, r }) => { document.getElementById('schedPause').value = p; document.getElementById('schedResume').value = r; }, { p: day(10), r: day(3) });
      await sc.click('[data-act="aff-schedule-save"]');
      await sc.waitForFunction(() => /after the pause day/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('a resume day before the pause day is refused', !(await sc.evaluate(() => (window.__QUERIES__ || []).some((q) => q.table === 'affiliates' && q._op === 'update'))));
      // The real thing: both days written, in one statement, on the ticked rows.
      await sc.evaluate(({ p, r }) => { document.getElementById('schedPause').value = p; document.getElementById('schedResume').value = r; }, { p: day(3), r: day(10) });
      await sc.click('[data-act="aff-schedule-save"]');
      await sc.waitForFunction(() => (window.__QUERIES__ || []).some((q) => q.table === 'affiliates' && q._op === 'update'), null, { timeout: 5000 });
      const set = await sc.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliates' && q._op === 'update').pop());
      R.eq([set?.patch?.pause_on, set?.patch?.resume_on], [day(3), day(10)], 'the two days are written as they were picked');
      R.eq((set?.filters || []).find((f) => f.op === 'in' && f.col === 'id')?.vals, [AFF], 'on the ticked rows');
      R.ok('and nothing is switched in Shopify yet', !(await sc.evaluate(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'set_shopify_codes_active'))));
      // The days DO go to Shopify, as dates: that is what stops the pause day
      // waiting on a run to be on time.
      await sc.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'arm_shopify_code_schedules'), null, { timeout: 5000 });
      const armed = await sc.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'arm_shopify_code_schedules').pop());
      R.ok('the days are written into Shopify as they are saved', Boolean(armed));
      R.eq(armed?.body?.affiliate_ids, [AFF], 'for the ticked rows');
      await sc.close();
    }
    // A scheduled day is on the row, so a schedule nobody can see cannot happen.
    {
      const schedTables = { ...loopTables,
        affiliates: loopTables.affiliates.map((a) => ({ ...a, pause_on: '2027-01-04', resume_on: null })) };
      const sr = await suite.open('/v2/affiliates/index.html', schedTables,
        { ready, rpc: { can_manage_affiliate_programs: true } });
      sr.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(sr);
      await toAffiliates(sr);
      await sr.waitForFunction(() => /pauses/.test(document.getElementById('affiliatesBody')?.textContent || ''), null, { timeout: 5000 });
      R.ok('the row says a pause is coming', true);
      await sr.close();
    }
    // Cancelling a schedule Shopify will not take: the store still holds the
    // cutoff it was armed with, and the run only ever visits affiliates with
    // a date set -- so the days go back as they were rather than leaving a
    // code to die on a day nobody can see (review cycle 1 of #1483).
    {
      const armedTables = { ...loopTables,
        affiliates: loopTables.affiliates.map((a) => ({ ...a, pause_on: '2027-01-04', resume_on: null })) };
      const rb = await suite.open('/v2/affiliates/index.html', armedTables,
        { ready, rpc: { can_manage_affiliate_programs: true },
          edge: { 'affiliate-invite': { status: 200, body: { results: [{ affiliate_id: AFF, codes: [{ code: 'PAT10', status: 'failed', reason: 'no dates for you' }] }] } } } });
      rb.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(rb);
      await toAffiliates(rb);
      await rb.click('#affiliatesBody [data-act="aff-select-all"], .af-ctl [data-act="aff-select-all"]');
      await rb.waitForSelector('[data-act="aff-schedule"]', { timeout: 5000 });
      await rb.click('[data-act="aff-schedule"]');
      await rb.waitForSelector('[data-act="aff-schedule-clear"]', { timeout: 5000 });
      await rb.click('[data-act="aff-schedule-clear"]');
      await rb.waitForFunction(() => /Try again/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const writes = await rb.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliates' && q._op === 'update').map((q) => q.patch));
      R.eq(writes.length >= 2, true, 'the clear is written, and then put back');
      R.eq(writes[writes.length - 1]?.pause_on, '2027-01-04', 'the day SILO holds is the day armed in the store again');
      // And the store is asked AGAIN for those days: arming a selection can
      // half-succeed, so a code whose cutoff really went must not be left
      // disagreeing with the day SILO just went back to (review cycle 2).
      const arms = await rb.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'arm_shopify_code_schedules').length);
      R.eq(arms >= 2, true, 'the restored days are written back to the store too');
      await rb.close();
    }
    // Ending an affiliate retires their codes and turns the live one off in Shopify (audit 2026-11-18).
    {
      const endTables = { ...loopTables, affiliate_codes: loopTables.affiliate_codes.map((c) => (c.id === 'c1' ? { ...c, shopify_discount_id: 'gid://shopify/DiscountCodeNode/55' } : c)) };
      const en = await suite.open('/v2/affiliates/index.html', endTables,
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c1', code: 'PAT10', status: 'ended' }] } } } });
      en.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(en);
      await toAffiliates(en);
      await affClick(en, '[data-act="affiliate-status"][data-s="terminated"]', 2);
      await en.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'affiliate-invite'), null, { timeout: 5000 });
      const ret = await en.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_codes' && q._op === 'update').pop());
      R.eq(ret?.patch?.status, 'retired', 'ending an affiliate retires their codes');
      R.eq((ret.filters.find((f) => f.op === 'in' && f.col === 'id') || {}).vals?.slice().sort(), ['c1', 'c2'], 'the live one and the waiting one');
      const endCall = await en.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'affiliate-invite').pop().body);
      R.eq([endCall.action, endCall.code_ids], ['end_shopify_codes', ['c1']], 'and turns the live one off in Shopify');
      await en.waitForFunction(() => /turned off in Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('and says so', true);
      await en.close();
    }
    // A second press after a half-done ending still turns the code off in
    // Shopify: the codes were retired by the first attempt, so "nothing is
    // live" must not be read as "nothing to do" (review of #1357).
    {
      const halfDone = { ...loopTables,
        affiliate_codes: [{ ...loopTables.affiliate_codes.find((c) => c.id === 'c1'), status: 'retired', shopify_discount_id: 'gid://shopify/DiscountCodeNode/55', shopify_ended_at: null }] };
      const rt = await suite.open('/v2/affiliates/index.html', halfDone,
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'c1', code: 'PAT10', status: 'ended' }] } } } });
      rt.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(rt);
      await toAffiliates(rt);
      await affClick(rt, '[data-act="affiliate-status"][data-s="terminated"]', 2);
      await rt.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'affiliate-invite'), null, { timeout: 5000 });
      const again = await rt.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'affiliate-invite').pop().body);
      R.eq([again.action, again.code_ids], ['end_shopify_codes', ['c1']], 'a retry turns off the code the first attempt retired but never ended');
      await rt.waitForFunction(() => /turned off in Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('and says so rather than reporting a clean ending', true);
      await rt.close();
    }
    // 26 live codes: ended in batches of 25, and a code with no answer is said to be still on (review on #1331).
    {
      const base = loopTables.affiliate_codes.find((c) => c.id === 'c1');
      const many = Array.from({ length: 26 }, (_, i) => ({ ...base, id: `cm${i}`, code: `PAT${i}`, status: 'active', shopify_discount_id: `gid://shopify/DiscountCodeNode/${i}` }));
      const mt = await suite.open('/v2/affiliates/index.html', { ...loopTables, affiliate_codes: many },
        { ready, rpc: { can_manage_affiliate_programs: true }, edge: { 'affiliate-invite': { status: 200, body: { results: [{ code_id: 'cm0', code: 'PAT0', status: 'ended' }] } } } });
      mt.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(mt);
      await toAffiliates(mt);
      await affClick(mt, '[data-act="affiliate-status"][data-s="terminated"]', 2);
      await mt.waitForFunction(() => /Still on in Shopify/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const sizes = await mt.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'affiliate-invite' && c.body.action === 'end_shopify_codes').map((c) => c.body.code_ids.length));
      R.eq(sizes, [25, 1], 'all 26 are sent, 25 at a time');
      R.ok('codes with no answer are reported as still on, not as off', true);
      await mt.close();
    }
    // One affiliate per company, added to another program with their own rate (Blake 2026-11-17).
    {
      const P2 = '66666666-6666-4666-8666-666666666666';
      const ap = await suite.open('/v2/affiliates/index.html', { ...loopTables, affiliate_programs: [...loopTables.affiliate_programs, { ...loopTables.affiliate_programs[0], id: P2, name: 'Wholesale', slug: 'wholesale' }] },
        { ready, rpc: { can_manage_affiliate_programs: true,
          affiliate_add_to_program: (args) => { window.__addArgs = args; return { affiliate_id: '77777777-7777-4777-8777-777777777777', added: true }; } } });
      ap.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ap);
      await toAffiliates(ap);
      await affClick(ap, '[data-act="aff-tool"][data-k="program"]');
      await ap.waitForSelector('#apProg', { timeout: 5000 });
      R.eq(await ap.evaluate(() => [...document.querySelectorAll('#apProg option')].map((o) => o.textContent)), ['Wholesale'], 'only the other programs are offered');
      await ap.click('[data-seg="apKind"][data-v="percent_of_net"]');
      await ap.fill('#apPct', '15');
      await ap.click('[data-act="aff-add-program"]');
      await ap.waitForFunction(() => /Added to Wholesale/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const args = await ap.evaluate(() => window.__addArgs);
      R.eq([args.p_program, args.p_commission_kind, args.p_commission_percent, args.p_commission_fixed_cents], [P2, 'percent_of_net', 15, null], 'adds them with their own rate, no second signup');
      await ap.close();
    }
    // One person across programs: the dialog says where they already are, and
    // does not offer to add them there again (20261121230000).
    {
      const P2 = '66666666-6666-4666-8666-666666666666';
      const P3 = '88888888-8888-4888-8888-888888888888';
      const two = await suite.open('/v2/affiliates/index.html',
        { ...loopTables, affiliate_programs: [...loopTables.affiliate_programs,
          { ...loopTables.affiliate_programs[0], id: P2, name: 'Wholesale', slug: 'wholesale' },
          { ...loopTables.affiliate_programs[0], id: P3, name: 'Outlet', slug: 'outlet' }] },
        { ready, rpc: { can_manage_affiliate_programs: true,
          // The fixture crosses into the page as SOURCE, with no closure, so
          // every id in it is written out rather than referenced.
          affiliate_person_programs: () => ([
            { affiliate_id: '22222222-2222-4222-8222-222222222222', program_id: '11111111-1111-4111-8111-111111111111', program_name: 'Creators', status: 'active' },
            { affiliate_id: 'aff-w', program_id: '66666666-6666-4666-8666-666666666666', program_name: 'Wholesale', status: 'active' }]) } });
      two.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(two);
      await toAffiliates(two);
      await affClick(two, '[data-act="aff-tool"][data-k="program"]');
      await two.waitForFunction(() => /Also in/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      const body = await text(two, '#afDialogBody');
      R.has(body, 'Also in Wholesale', 'the dialog says which other programs they are already in');
      R.has(body, 'one payout address', 'and that their PayPal is the same in every one');
      R.eq(await two.evaluate(() => [...document.querySelectorAll('#apProg option')].map((o) => o.textContent)), ['Outlet'],
        'a program they are already in is not offered again');
      await two.close();
    }
    // And where that read fails the dialog is what it was before it existed.
    {
      const P2 = '66666666-6666-4666-8666-666666666666';
      const noRead = await suite.open('/v2/affiliates/index.html',
        { ...loopTables, affiliate_programs: [...loopTables.affiliate_programs,
          { ...loopTables.affiliate_programs[0], id: P2, name: 'Wholesale', slug: 'wholesale' }] },
        { ready, rpc: { can_manage_affiliate_programs: true,
          affiliate_person_programs: () => ({ __error: { message: 'fixture: function does not exist', code: '42883' } }) } });
      noRead.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(noRead);
      await toAffiliates(noRead);
      await affClick(noRead, '[data-act="aff-tool"][data-k="program"]');
      await noRead.waitForSelector('#apProg', { timeout: 5000 });
      R.eq(await noRead.evaluate(() => [...document.querySelectorAll('#apProg option')].map((o) => o.textContent)), ['Wholesale'],
        'with their memberships unreadable every other program is offered, as before');
      R.not(await text(noRead, '#afDialogBody'), 'Also in', 'and nothing is claimed about where they are');
      await noRead.close();
    }
    // Workflow tabs show the list first: the To do strip stays off the page.
    await loop.setViewportSize({ width: 1280, height: 520 });
    await closeDialog(loop);
    await loop.click('#tabs [data-tab="people"]');
    await loop.waitForFunction(() => !!document.querySelector('#afCreatorsList'), null, { timeout: 5000 });
    R.ok('prospects tab does not repeat the Overview To do strip', !(await loop.evaluate(() => {
      const el = document.getElementById('nextStep');
      return el && !el.hidden && el.textContent.trim().length > 0;
    })));
    // ...and the panel it leads with is still shown whole. `.silo-main` is a
    // scrolling flex column, so a tall panel in a short window shrinks to fit
    // and cuts off its own last rows unless its children refuse to shrink.
    // The strip this was first measured on is gone; the rule that saved it
    // still covers every panel, so measure it where it now applies.
    const pinch = await loop.$eval('.af-panel[data-panel="people"]', (el) => el.scrollHeight - el.clientHeight);
    R.ok(`a tall panel is shown whole in a short window (hidden by ${pinch}px)`, pinch <= 1);
    await loop.setViewportSize({ width: 1280, height: 900 });
    // The rep's own photo wins over the one found for them.
    await loop.context().route('https://photos.invalid/pat-own.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO_PNG }));
    await closeDialog(loop);
    await toAffiliates(loop);
    await toTiles(loop, '#affiliatesBody');
    await loop.waitForFunction(() => !!document.querySelector('#affiliatesBody .af-catalog-thumb'), null, { timeout: 5000 });
    R.ok('an affiliate card shows the photo the rep set in the portal', !!(await loop.$('#affiliatesBody img.af-avatar-photo[src="https://photos.invalid/pat-own.png"]')));
    // Approving a creator drafts the program's own message, filled in.
    await closeDialog(loop);
    await loop.click('#tabs [data-tab="people"]');
    await loop.waitForFunction(() => !!document.querySelector('#prospectsBody [data-act="prospect-status"][data-s="approved"]'), null, { timeout: 5000 });
    await toDiscovery(loop);
    await loop.click('#prospectsBody [data-act="prospect-status"][data-s="approved"]');
    await loop.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 }).catch(() => {});
    const draft = await loop.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').pop(); const r = q?.rows; return Array.isArray(r) ? r[0] : r; });
    R.eq([draft?.subject, draft?.body], ['Ride with Brand A', 'Yo Sam Runs! Join us: {signup_link}'], 'a new draft starts from the program\'s own message, filled in');
    await closeDialog(loop);
    await loop.click('#tabs [data-tab="payouts"]');
    await loop.waitForFunction(() => !!document.querySelector('#payoutsBody #moneyPayouts'), null, { timeout: 5000 });
    R.ok('the Update button is no longer the way commissions happen', !(await loop.$('#payoutsBody [data-act="commissions-run"]')));
    await closeDialog(loop);
    await loop.click('#tabs [data-tab="program"]');
    // Setup is a settings page: a card per subject, chips instead of
    // dropdowns, and it saves as you go -- no Save button on a live program.
    R.ok('settings leads with name, status and what you pay', !!(await loop.$('#programBody div.af-settings-col:first-of-type #pName')) && !!(await loop.$('#programBody div.af-settings-col:first-of-type #pKind')));
    R.ok('status is a row of chips, not a dropdown', (await loop.$$('#programBody [data-seg="pStatus"]')).length === 4 && !(await loop.$('#programBody select#pStatus')));
    R.ok('a live program has no Save button', !(await loop.$('#programBody [data-act="save-program"]')));
    R.ok('the message to creators is prepped on Comms, not Setup', !(await loop.$('#programBody #pOutBody')));
    R.ok('Setup folds nothing open', !(await loop.$('#programBody details, #shareBody details')));
    if (process.env.STUDIO_SHOT) { await loop.setViewportSize({ width: 1280, height: 1200 }); await (await loop.$('#programBody')).screenshot({ path: process.env.STUDIO_SHOT }); }
    R.eq(await loop.inputValue('#pAutoPct'), '10', 'settings shows the % off for new affiliates');
    await loop.fill('#pAutoPct', '');
    await loop.press('#pAutoPct', 'Tab');
    await loop.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 });
    await loop.waitForFunction(() => document.getElementById('setSaved')?.textContent === 'Saved', null, { timeout: 5000 });
    const progRow = await loop.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch);
    R.ok('blank saves as off (null), not 0', progRow && 'default_discount_percent' in progRow && progRow.default_discount_percent === null);
    R.ok('a Setup save does not touch the message template', progRow && !('outreach_body' in progRow));
    // Several Shopify stores: the brand ticks which ones count (20261117030000).
    R.eq(await loop.$$eval('#programBody .pStore', (els) => els.map((e) => `${e.textContent}:${e.classList.contains('is-on')}`).join()), 'brand-a:true,brand-a-retail:true', 'every store is ticked while the program covers all of them');
    const beforeStore = await loop.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').length);
    await loop.click('#programBody .pStore[data-store="brand-a-retail.myshopify.com"]');
    await loop.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').length > n, beforeStore, { timeout: 5000 });
    const storeRow = await loop.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch);
    R.eq(JSON.stringify(storeRow?.shop_domains), '["brand-a.myshopify.com"]', 'unticking a store saves only the stores still ticked');
    await loop.click('#programBody [data-seg="pKind"][data-v="fixed_per_order"]');
    R.ok('choosing a fixed amount shows the amount, not the percent', await loop.evaluate(() => document.getElementById('rowPct').hidden && !document.getElementById('rowFixed').hidden));
    await loop.close();
    const nomoney = await suite.open('/v2/affiliates/index.html', loopTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: false } });
    await toProgram(nomoney);
    R.not(await text(nomoney, '#overviewBody'), 'payout to approve', 'someone who cannot approve money is not asked to');
    await nomoney.close();

    ran.push(1); }
    if (part === 2) {
    // ── no logic buttons: the nightly run and automatic emails do it ──────
    const PX = '66666666-6666-4666-8666-666666666666';
    const autoMail = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_payouts: [{ id: PX, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'exported', amount_cents: 700, currency: 'USD', item_count: 1, created_at: now, approved_at: now }] },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true, affiliate_mark_payout_paid: true },
        edge: { 'affiliate-invite': { status: 200, body: { email: 'sent' } } } });
    autoMail.on('pageerror', (e) => errors.push(e.message));
    R.ok('no Match orders, Calculate, Update now, Tell affiliate, Email codes or outcome buttons anywhere',
      !(await autoMail.$('[data-act="resolve"], [data-act="accrue"], [data-act="update-commissions"], [data-act="payout-notify"], [data-act="notify-codes"], [data-act="draft-outcome"]')));
    await closeDialog(autoMail);
    await autoMail.click('#tabs [data-tab="payouts"]');
    await autoMail.waitForFunction(() => !!document.querySelector('#payoutsBody [data-act="payout-paid"]'), null, { timeout: 5000 });
    await autoMail.fill(`#ref-${PX}`, 'BANK-1');
    await autoMail.fill(`#pev-${PX}`, 'bank statement');
    await autoMail.click('#payoutsBody [data-act="payout-paid"]');
    await autoMail.click('#payoutsBody [data-act="payout-paid"]').catch(() => {});   // the confirm
    await autoMail.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'affiliate-invite'), null, { timeout: 5000 }).catch(() => {});
    const told = await autoMail.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'affiliate-invite').map((c) => c.body));
    R.ok('recording a payment emails the affiliate on its own, about that payout', told.length === 1 && told[0].kind === 'payout_status' && told[0].payout_id === '66666666-6666-4666-8666-666666666666' && told[0].affiliate_id === AFF);
    R.has(await text(autoMail, '#status'), 'The affiliate was emailed', 'and says so');
    await autoMail.close();

    // A payout paid some other way (Send all, a PayPal payment that settled
    // later) is announced when the page next loads, once.
    const PY2 = '77777777-7777-4777-8777-777777777777';
    const PA9 = '99999999-9999-4999-8999-999999999999';
    const catchUp = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_notifications: [], affiliate_payouts: [
        { id: PY2, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'marked_paid', amount_cents: 900, currency: 'USD', item_count: 1, created_at: now, approved_at: now, marked_paid_at: new Date().toISOString(), paid_notice_claimed_at: null, paid_notice_done_at: null },
        { id: PX, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'marked_paid', amount_cents: 900, currency: 'USD', item_count: 1, created_at: now, approved_at: now, marked_paid_at: '2026-01-01T00:00:00Z', paid_notice_claimed_at: null, paid_notice_done_at: null },
        { id: PA9, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'marked_paid', amount_cents: 900, currency: 'USD', item_count: 1, created_at: now, approved_at: now, marked_paid_at: new Date().toISOString(), paid_notice_claimed_at: new Date().toISOString(), paid_notice_done_at: new Date().toISOString() },
      ] },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true }, edge: { 'affiliate-invite': { status: 200, body: { email: 'sent' } } } });
    catchUp.on('pageerror', (e) => errors.push(e.message));
    await catchUp.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'affiliate-invite'), null, { timeout: 5000 }).catch(() => {});
    await closeDialog(catchUp);
    await catchUp.click('#tabs [data-tab="payouts"]');
    await catchUp.waitForTimeout(500);
    const caught = await catchUp.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'affiliate-invite').map((c) => c.body.payout_id));
    R.eq(caught.join(), '77777777-7777-4777-8777-777777777777', 'a recently paid payout never announced is announced once; an old one, or one already reserved, is not');
    await catchUp.close();

    // A background refresh that lands while someone is typing does not wipe it.
    const PROG3 = '88888888-8888-4888-8888-888888888888';
    const typing = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: [{ ...tables.affiliate_programs[0], id: PROG3 }],
        affiliate_prospects: [{ ...tables.affiliate_prospects[0], program_id: PROG3, evidence: { title: 'Sam Runs' } }] },
      { ready, rpc: { can_manage_affiliate_programs: true } });
    typing.on('pageerror', (e) => errors.push(e.message));
    let releasePhotos; const photosHeld = new Promise((r) => { releasePhotos = r; });
    await typing.route('**/functions/v1/affiliate-research', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'refresh_photos') { await photosHeld; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 1, stored: 1 }) }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 0, updated: 0 }) });
    });
    await typing.evaluate(() => { try { Object.keys(localStorage).filter((k) => k.startsWith('silo.affiliates.autorefresh.')).forEach((k) => localStorage.removeItem(k)); } catch (_) {} });
    await typing.reload();
    await typing.waitForFunction(() => !!document.querySelector('#tabs [data-tab="people"]'), null, { timeout: 5000 });
    await openAddCreators(typing);
    await typing.fill('#mpName', 'Half typed');
    await typing.click('body');   // focus off the field: only the typed value keeps it
    const loadsBefore = await typing.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs').length);
    releasePhotos();
    await typing.waitForTimeout(1200);
    R.eq(await typing.inputValue('#mpName'), 'Half typed', 'what someone typed survives a background refresh');
    R.ok('and the page was not reloaded under them', (await typing.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs').length)) === loadsBefore);
    await typing.close();

    // The other order: the form is clean when the photos land, and the person
    // starts typing while the redraw's own reads are still out.
    const typing2 = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: [{ ...tables.affiliate_programs[0], id: PROG3 }],
        affiliate_prospects: [{ ...tables.affiliate_prospects[0], program_id: PROG3, evidence: { title: 'Sam Runs' } }] },
      { ready, rpc: { can_manage_affiliate_programs: true } });
    typing2.on('pageerror', (e) => errors.push(e.message));
    let release2; const held2 = new Promise((r) => { release2 = r; });
    await typing2.route('**/functions/v1/affiliate-research', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'refresh_photos') { await held2; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 1, stored: 1 }) }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 0, updated: 0 }) });
    });
    await typing2.evaluate(() => { try { Object.keys(localStorage).filter((k) => k.startsWith('silo.affiliates.autorefresh.')).forEach((k) => localStorage.removeItem(k)); } catch (_) {} });
    await typing2.reload();
    await typing2.waitForFunction(() => !!document.querySelector('#tabs [data-tab="people"]'), null, { timeout: 5000 });
    // An inline field, not the dialog: a dialog keeps what is in it across a
    // redraw, so only a field in the page itself can show the recheck working.
    await toDiscovery(typing2);
    await openFind(typing2);
    // Hold the redraw's reads, let the photos land on a clean form, then type.
    await typing2.evaluate(() => { let open; window.__FIXTURE_TABLE_GATES__ = { affiliate_programs: new Promise((r) => { open = r; }) }; window.__openGate = open; });
    release2();
    await typing2.waitForTimeout(600);
    await typing2.fill('#rsFocus', 'Typed during the reads');
    await typing2.click('body');
    await typing2.evaluate(() => { window.__openGate(); window.__FIXTURE_TABLE_GATES__ = {}; });
    await typing2.waitForTimeout(800);
    R.eq(await typing2.inputValue('#rsFocus'), 'Typed during the reads', 'typing that starts during the redraw\'s reads survives too');
    await typing2.close();

    // ── payout export: the file is what the database claimed ─────────────
    // Two payouts look approved on the page; by the time Export runs one was
    // voided elsewhere, so the claim returns only the other. The file must
    // hold exactly the claimed one, and its fingerprint goes to that batch.
    const PA = '33333333-3333-4333-8333-333333333333';
    const PB = '44444444-4444-4444-8444-444444444444';
    const PROG2 = '55555555-5555-4555-8555-555555555555';
    const payTables = { ...tables, affiliate_programs: [...tables.affiliate_programs, { ...tables.affiliate_programs[0], id: PROG2, name: 'Beta', slug: 'beta' }], affiliate_payouts: [
      { id: PA, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'approved', amount_cents: 500, currency: 'USD', item_count: 1, created_at: now, approved_at: now },
      { id: PB, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'approved', amount_cents: 900, currency: 'USD', item_count: 2, created_at: now, approved_at: now },
    ] };
    const pay = await suite.open('/v2/affiliates/index.html', payTables, { ready, rpc: {
      can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
      // The user switches program while the claim is in flight.
      affiliate_claim_payout_export: (args) => { (window.__rpcCalls = window.__rpcCalls || []).push(['claim', args]); const sel = document.getElementById('programSel'); sel.value = '55555555-5555-4555-8555-555555555555'; sel.dispatchEvent(new Event('change')); return { batch_id: 'batch-1', payouts: [{ id: '33333333-3333-4333-8333-333333333333', affiliate_id: '22222222-2222-4222-8222-222222222222', amount_cents: 500, currency: 'USD', item_count: 1, approved_at: new Date().toISOString(), status: 'exported' }], skipped: ['44444444-4444-4444-8444-444444444444'] }; },
      affiliate_set_payout_export_fingerprint: (args) => { (window.__rpcCalls = window.__rpcCalls || []).push(['fp', args]); return 1; },
    } });
    pay.on('pageerror', (e) => errors.push(e.message));
    await pay.evaluate(() => { window.__files = []; window.__names = []; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__names.push(this.download); return click.call(this); }; const orig = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.__files.push(t)); return orig.call(URL, b); };
      // The test server is plain http, where browsers withhold crypto.subtle.
      if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', { value: { digest: async () => new Uint8Array(32).buffer } }); });
    await closeDialog(pay);
    await pay.click('#tabs [data-tab="payouts"]');
    await pay.click('#payoutsBody [data-act="payout-export"]');
    await pay.click('#payoutsBody [data-act="payout-export"]');
    await pay.waitForFunction(() => (window.__files || []).length && (window.__rpcCalls || []).some((c) => c[0] === 'fp'), null, { timeout: 5000 });
    const [file] = await pay.evaluate(() => window.__files);
    const rpcCalls = await pay.evaluate(() => window.__rpcCalls);
    R.ok('the claim runs before the file exists', rpcCalls[0][0] === 'claim');
    const [fname] = await pay.evaluate(() => window.__names);
    R.ok('a program switch mid-claim does not relabel the file', /^payouts-creators-/.test(fname || ''));
    R.has(file, 'Pat Trails', 'the payee comes from the program that was exported');
    R.has(file, PA, 'the claimed payout is in the file');
    R.not(file, PB, 'a payout the database did not claim is not in the file');
    R.ok('the fingerprint is recorded against the claimed batch', rpcCalls.some((c) => c[0] === 'fp' && c[1].p_batch === 'batch-1'));
    // Money is the company's (Blake 2026-11-25: "money - should not be
    // tabbed at program level...all entity level"): no program picker, and
    // with two programs each payout names its own. The switch above narrowed
    // the page to Beta (the header switcher, 2026-12-15); All shows everyone.
    await pay.selectOption('#programSel', '*');
    await pay.waitForFunction(() => /Pat Trails/.test(document.querySelector('#payoutsBody')?.textContent || ''), null, { timeout: 5000 });
    R.ok('Money has no program picker', await pay.evaluate(() => { const el = document.getElementById('progPick'); return !el || el.hidden || !el.querySelector('[data-act="pick-prog"]'); }));
    // The payouts list is a table since 2026-12-03; the program is named on
    // the row, under the affiliate, and the assertion follows it there.
    R.ok('each payout names its program', await pay.evaluate(() => [...document.querySelectorAll('#payoutsBody table.bcn-table tbody tr')].some((el) => /Creators/.test(el.textContent))));
    await openRecords(pay);
    await recTab(pay, 'money');
    R.has(await text(pay, '#recordsBody'), '$1,234.56', 'a period total comes from the database, not the lines on the page');
    await pay.close();

    // ── a hand-typed bonus is not typed in twice ─────────────────────────
    // A manual adjustment is the one money line in Studio with nothing behind
    // it: no order, no accrual, no provider. Typing it twice just raises what
    // is owed, and nothing on the page would say so. The first press warns and
    // writes nothing; pressing again goes through, because a repeat can be
    // deliberate.
    {
      const dupTables = { ...tables, affiliate_commission_ledger: [...tables.affiliate_commission_ledger,
        { id: 'adj1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'manual_adjustment', source: 'manual',
          amount_cents: 2500, currency: 'USD', memo: 'Launch bonus', created_at: now }] };
      const dup = await suite.open('/v2/affiliates/index.html', dupTables, { ready, rpc: {
        can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      dup.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(dup);
      // The adjustment form lives under Records -> Ledger, where the
      // commission ledger it writes to is shown.
      await openRecords(dup);
      await recTab(dup, 'money');
      await dup.waitForFunction(() => !!document.getElementById('adjAmt'), null, { timeout: 5000 });
      const typeAdj = async (amt, memo) => dup.evaluate(([a, m]) => {
        document.getElementById('adjAmt').value = a;
        document.getElementById('adjMemo').value = m;
      }, [amt, memo]);
      const ledgerWrites = () => dup.evaluate(() => (window.__QUERIES__ || [])
        .filter((q) => q.table === 'affiliate_commission_ledger' && q._op === 'insert').length);

      await typeAdj('25.00', 'Launch bonus');
      await dup.click('[data-act="adjust"]');
      await dup.click('[data-act="adjust"]');
      await dup.waitForFunction(() => /already added/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(dup, '#status'), '$25.00', 'the warning names the amount already on the ledger');
      R.eq(await ledgerWrites(), 0, 'and nothing was written');

      // Pressing again, same amount and reason: the person meant it.
      await dup.click('[data-act="adjust"]');
      await dup.click('[data-act="adjust"]');
      await dup.waitForFunction(() => /Adjustment added/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 });
      R.eq(await ledgerWrites(), 1, 'a deliberate repeat goes through on the second ask');

      // A DIFFERENT adjustment is never held up.
      await dup.waitForFunction(() => !!document.getElementById('adjAmt'), null, { timeout: 5000 });
      await typeAdj('40.00', 'Second week');
      await dup.click('[data-act="adjust"]');
      await dup.click('[data-act="adjust"]');
      await dup.waitForFunction(() => (window.__QUERIES__ || []).filter((q) => q.table === 'affiliate_commission_ledger' && q._op === 'insert').length === 2, null, { timeout: 5000 });
      R.ok('an adjustment nothing matches is written straight away', true);
      await dup.close();
    }

    // Money is the company's: one Export press sends every program's
    // approved payouts, one claim and one file per program.
    {
      const P1 = '71111111-1111-4111-8111-111111111111'; const P2 = '72222222-2222-4222-8222-222222222222';
      const PROG2 = '55555555-5555-4555-8555-555555555555';
      const twoPay = { ...tables, affiliate_programs: [...tables.affiliate_programs, { ...tables.affiliate_programs[0], id: PROG2, name: 'Beta', slug: 'beta' }], affiliate_payouts: [
        { id: P1, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'approved', amount_cents: 500, currency: 'USD', item_count: 1, created_at: now, approved_at: now },
        { id: P2, company_entity_id: CO, program_id: PROG2, affiliate_id: AFF, status: 'approved', amount_cents: 700, currency: 'USD', item_count: 1, created_at: now, approved_at: now },
        { id: 'pd1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'draft', amount_cents: 111, currency: 'USD', item_count: 1, created_at: now },
        { id: 'pd2', company_entity_id: CO, program_id: PROG2, affiliate_id: AFF, status: 'draft', amount_cents: 222, currency: 'USD', item_count: 1, created_at: now },
      ] };
      const tp = await suite.open('/v2/affiliates/index.html', twoPay, { ready, rpc: {
        can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
        affiliate_claim_payout_export: (args) => { (window.__claims = window.__claims || []).push(args); return { batch_id: `b-${args.p_program}`, payouts: [], skipped: [] }; },
        affiliate_set_payout_export_fingerprint: () => 1,
      } });
      tp.on('pageerror', (e) => errors.push(e.message));
      await tp.evaluate(() => { window.__names = []; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__names.push(this.download); return click.call(this); };
        if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', { configurable: true, value: { digest: async () => new Uint8Array(32).buffer } }); });
      await closeDialog(tp);
      await tp.click('#tabs [data-tab="payouts"]');
      await tp.click('#payoutsBody [data-act="payout-export"]');
      await tp.click('#payoutsBody [data-act="payout-export"]');
      await tp.waitForFunction(() => (window.__claims || []).length === 2, null, { timeout: 5000 }).catch(() => {});
      const claims = await tp.evaluate(() => (window.__claims || []).map((c) => [c.p_program, c.p_payouts]).sort());
      R.eq(claims, [[PROG2, [P2]], [PROG, [P1]]].sort(), 'one Export claims each program\'s own approved payouts');
      R.eq((await tp.evaluate(() => window.__names)).map((n) => n.split('-')[1]).sort(), ['beta', 'creators'], 'and downloads one file per program');
      // The search narrows a tick list too, and Select all with it. The ticks
      // are on the In flight slice of the one payout list: a mixed list holds
      // balances that are not payouts, so Select all is not offered over it.
      await tp.click('#moneyPayouts [data-act="money-view"][data-k="inflight"]');
      await tp.waitForSelector('#payoutsBody .af-q-pick', { timeout: 5000 });
      await tp.fill('#studioQ', 'beta'); await tp.waitForTimeout(400);
      R.eq(await tp.evaluate(() => [...document.querySelectorAll('#payoutsBody .af-q-pick')].map((x) => x.dataset.id)), ['pd2'], 'a search narrows the ticked payouts to the matches');
      await tp.fill('#studioQ', ''); await tp.waitForTimeout(400);
      R.ok('and the slice a person chose survives the search', await tp.evaluate(() => !!document.querySelector('#moneyPayouts [data-act="money-view"][data-k="inflight"].bcn-tab--active')));
      await tp.click('#moneyPayouts [data-act="money-view"][data-k="all"]');
      await tp.waitForTimeout(200);
      // A button on a company tab works in its row's program, and that is the
      // program a one-program tab opens on next.
      await tp.click(`#payoutsBody [data-act="payout-void-open"][data-id="${P2}"]`);
      await tp.click('#tabs [data-tab="program"]');
      await tp.waitForSelector('#progPick:not([hidden]) .af-seg-btn.is-on', { timeout: 5000 });
      R.eq(await tp.evaluate(() => document.querySelector('#progPick .af-seg-btn.is-on')?.textContent), 'Beta', 'a row button works in the program of its row');
      await tp.close();
    }
    // ── "why didn't this order count?" answered on the page (Blake 2026-11-18) ──
    {
      const lkTables = { ...tables,
        affiliate_commission_ledger: [
          { id: 'l1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, attribution_id: 'a1', kind: 'accrual', amount_cents: 500, currency: 'USD', order_id: '1001', created_at: '2026-11-02T00:00:00Z' },
          { id: 'l2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, attribution_id: 'a1', kind: 'refund_adjustment', amount_cents: -200, currency: 'USD', order_id: '1001', memo: 'commissionable base fell to 3000 minor units', created_at: '2026-11-09T00:00:00Z' }],
        affiliate_payout_items: [{ company_entity_id: CO, payout_id: 'pz', ledger_entry_id: 'l1', amount_cents: 500 }],
        affiliate_payouts: [{ id: 'pz', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'approved', amount_cents: 500, currency: 'USD', created_at: now }],
        shopify_orders: [{ company_entity_id: CO, order_number: '#2002', discount_codes: ['SPRING'] }] };
      const lk = await suite.open('/v2/affiliates/index.html', lkTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      lk.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(lk);
      await lk.click('#tabs [data-tab="payouts"]');
      // Asked now and then, so it is a link at the foot of the payout list
      // rather than a form parked under the payments (Blake 2026-12-03).
      await lk.click('#payoutsBody [data-act="order-lookup-open"]');
      await lk.waitForSelector('#olq', { timeout: 5000 });
      await lk.fill('#olq', '#1001');
      await lk.click('[data-act="order-lookup"]');
      await lk.waitForFunction(() => /Eligible for commission/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      const card1 = await text(lk, '#afDialogBody');
      R.ok('an order shows its code, why it counted and the eligible amount', card1.includes('PAT10') && card1.includes('Earns: only code on order') && card1.includes('$50.00'));
      R.ok('and every commission line, with where it went', card1.includes('Earned') && card1.includes('in an approved payout') && card1.includes('Taken back (refund or cancellation)') && card1.includes('not in a payout yet'));
      R.has(card1, '$3.00', 'with the net after the refund');
      await lk.fill('#olq', '2002');
      await lk.click('[data-act="order-lookup"]');
      await lk.waitForFunction(() => /not a code in/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(lk, '#afDialogBody'), 'SPRING', 'an order that did not count says which code it used');
      await lk.fill('#olq', '9999');
      await lk.click('[data-act="order-lookup"]');
      await lk.waitForFunction(() => /SILO has no order 9999 yet/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      R.ok('an order SILO has not read yet says so', true);
      await closeDialog(lk);
      R.ok('and Money itself is payments, not a lookup form', !(await lk.$('#payoutsBody #olq')));
      // Explain, on an order in Records, opens the same dialog on that order.
      await openRecords(lk);
      await recTab(lk, 'orders');
      await lk.click('#recordsBody [data-act="order-explain"]');
      await lk.waitForFunction(() => /Eligible for commission/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(lk, '#afDialogBody'), 'PAT10', 'Explain on an order in Records opens the lookup on that order');
      await closeDialog(lk);
      await lk.close();
    }

    // ── two calendar dates, and the period they are compared against ──────
    // Blake 2026-11-20: "need date filtering where possible by selecting
    // calendar dates". A range older than the 180 days the page loads must
    // bring BOTH the chosen window and the one before it, or every comparison
    // reads as "new" against a December nobody read.
    {
      const old = (id, day, cents) => ({ id, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: id, order_number: `#${id}`, order_day: day, order_currency: 'USD', codes_on_order: 1, matched_code: 'PAT10', basis: 'single_affiliate_code', gross_subtotal_cents: cents, refunded_subtotal_cents: 0, commissionable_cents: cents });
      const calTables = { ...tables, affiliate_attributions: [
        ...tables.affiliate_attributions,
        old('j1', '2026-01-10', 20000), old('d1', '2025-12-10', 10000)] };
      const cal = await suite.open('/v2/affiliates/index.html', calTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      cal.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(cal);
      await toProgram(cal);
      await cal.waitForSelector('#ovhFrom', { timeout: 5000 });
      await cal.fill('#ovhFrom', '2026-01-31');
      await cal.fill('#ovhTo', '2026-01-01');
      await cal.click('[data-act="ov-range"][data-ns="ovh"]');
      await cal.waitForFunction(() => /first date comes first/i.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.ok('dates in the wrong order are refused, not read as an empty month', true);
      await cal.fill('#ovhFrom', '2026-01-01');
      await cal.fill('#ovhTo', '2026-01-31');
      await cal.click('[data-act="ov-range"][data-ns="ovh"]');
      await cal.waitForFunction(() => /\$2,000|\$200/.test(document.querySelectorAll('#overviewBody .af-ov-metric')[0]?.textContent || ''), null, { timeout: 8000 });
      const salesTile = await cal.evaluate(() => (document.querySelectorAll('#overviewBody .af-ov-metric')[0] || {}).textContent || '');
      R.has(salesTile, '$200', 'the chosen month is read even though it is older than the loaded window');
      R.not(salesTile, 'new', 'and it is compared against the month before it, which is loaded too');
      R.has(salesTile, '%', 'so the comparison is a real change');
      await cal.close();

      // The start can sit inside the loaded history while the period it is
      // compared against does not: June to November needs the December
      // before it, which a 180-day read does not hold.
      const wideTables = { ...tables, affiliate_attributions: [
        ...tables.affiliate_attributions,
        old('w1', '2026-07-01', 30000), old('w2', '2026-01-05', 15000)] };
      const wide = await suite.open('/v2/affiliates/index.html', wideTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      wide.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(wide);
      await toProgram(wide);
      await wide.waitForSelector('#ovhFrom', { timeout: 5000 });
      await wide.fill('#ovhFrom', '2026-06-01');
      await wide.fill('#ovhTo', '2026-11-10');
      await wide.click('[data-act="ov-range"][data-ns="ovh"]');
      await wide.waitForFunction(() => /\$3\d\d/.test(document.querySelectorAll('#overviewBody .af-ov-metric')[0]?.textContent || ''), null, { timeout: 8000 });
      const wideTile = await wide.evaluate(() => (document.querySelectorAll('#overviewBody .af-ov-metric')[0] || {}).textContent || '');
      R.not(wideTile, 'new', 'a range starting inside the loaded history still loads the period it is compared against');
      await wide.close();
    }

    // ── autosave belongs to the program it was made on ────────────────────
    // Edit program A's name, then switch to B before the save fires. The edit
    // must land on A, with A's values -- never on B, and never be dropped.
    const two = await suite.open('/v2/affiliates/index.html', payTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    two.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(two);
    await two.click('#tabs [data-tab="program"]');
    await two.waitForSelector('#pName', { timeout: 5000 });
    await two.fill('#pName', 'Edited A');
    await two.press('#pName', 'Tab');
    await two.click(`#progPick [data-act="pick-prog"][data-id="${PROG2}"]`);
    await two.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 }).catch(() => {});
    await two.waitForTimeout(500);
    const twoUps = await two.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update')
      .map((q) => ({ id: (q.filters.find((f) => f.col === 'id') || {}).val, name: q.patch?.name })));
    R.ok('the edit is saved to the program it was made on', twoUps.some((u) => u.id === PROG && u.name === 'Edited A'));
    R.ok('and nothing is written to the program switched to', !twoUps.some((u) => u.id === PROG2));
    // Starting a new program right after an edit: the edit still lands on the
    // program it was made on, not read from the blank form that replaced it.
    await two.waitForFunction(() => document.querySelector('#progPick [aria-checked="true"]')?.dataset.id === '55555555-5555-4555-8555-555555555555' && !!document.getElementById('pName'), null, { timeout: 5000 });
    await two.evaluate(() => { window.__QUERIES__.length = 0; });
    await two.fill('#pName', 'Edited again');
    await two.press('#pName', 'Tab');
    await two.click('#btnNewProgram');
    await two.waitForTimeout(700);
    const newUps = await two.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update')
      .map((q) => ({ id: (q.filters.find((f) => f.col === 'id') || {}).val, name: q.patch?.name })));
    R.ok('an edit made just before New program is saved as it was made', newUps.length === 1 && newUps[0].id === PROG2 && newUps[0].name === 'Edited again');
    await two.close();

    // ── staff page, as a member who cannot manage ─────────────────────────
    // Send/code allowed on a SILO grant; tab copy stays vendor-neutral (no app name).
    const withAi = { ...tables, silo_api_grants: [
      { id: 'g1', user_id: 'test-user', company_entity_id: CO, client_id: 'c-claude', scopes: ['data:read', 'outreach:send', 'codes:create'], expires_at: '2099-01-01T00:00:00Z', revoked_at: null },
      { id: 'g2', user_id: 'test-user', company_entity_id: CO, client_id: 'c-gpt', scopes: ['data:read'], expires_at: '2099-01-01T00:00:00Z', revoked_at: null },
      { id: 'g3', user_id: 'test-user', company_entity_id: CO, client_id: 'c-old', scopes: ['outreach:send'], expires_at: '2099-01-01T00:00:00Z', revoked_at: '2026-11-01T00:00:00Z' },
    ] };
    const ai = await suite.open('/v2/affiliates/index.html', withAi, { ready, rpc: {
      can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
      silo_api_connection_labels: `function () { return [{ grant_id: 'g1', client_name: 'Claude' }, { grant_id: 'g2', client_name: 'ChatGPT' }, { grant_id: 'g3', client_name: 'Old Bot' }]; }`,
    } });
    await closeDialog(ai);
    await openPlace(ai, 'comms');
    await ai.waitForFunction(() => !!document.querySelector('#outreachBody .af-surface'), null, { timeout: 5000 });
    await toQueue(ai);
    const how = await text(ai, '#aiSendHow');
    R.has(how, 'sends these from your own mailbox', 'the handoff says what happens, from the person\u2019s side');
    R.has(how, 'ticks them off here', 'and that nothing is left for them to mark');
    R.not(how, 'MCP', 'the copy does not name the protocol');
    R.not(how, 'Claude', 'tab copy does not hardcode an app vendor name');
    R.not(how, 'ChatGPT', 'tab copy does not name other connections');
    R.ok('with an app that can send, the button manages connections instead', !!(await ai.$('#outreachBody a.bcn-btn[href="../settings-connect-ai.html"]:not(.bcn-btn--primary)')) && !(await ai.$('#outreachBody a.bcn-btn--primary[href="../settings-connect-ai.html"]')));
    await openCodeTool(ai);
    R.eq(await ai.inputValue('#cHow'), 'ai', 'with an AI connected, new codes still default to SILO making them');
    R.has(await text(ai, '#aiCodesHow'), 'Shopify codes', 'Affiliates explains codes via MCP without naming an app');
    await ai.evaluate(() => { window.__COPIED__ = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__COPIED__ = t; } } }); });
    await ai.click('#aiCodesHow [data-act="copy-codes-prompt"]');
    await ai.waitForFunction(() => window.__COPIED__ !== null, null, { timeout: 5000 });
    R.has(await ai.evaluate(() => window.__COPIED__), 'mark each one created in SILO', 'one click copies the prompt for their AI');
    await ai.close();

    const member = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: false, can_approve_affiliate_commissions: false } });
    member.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(member);
    await member.click('#tabs [data-tab="people"]');
    R.ok('a member is not offered approve/reject', !(await member.$('#prospectsBody [data-act="prospect-status"]')))
    R.ok('a member is not offered AI research or import', !(await member.$('#prospectsBody [data-act="d-find-open"]')) && !(await member.$('#prospectsBody [data-act="research-run"]')) && !(await member.$('#prospectsBody [data-act="import-run"]')));
    await closeDialog(member);
    await member.click('#tabs [data-tab="payouts"]');
    R.ok('a member is not offered payouts', !(await member.$('#payoutsBody [data-act="payout-build"]')))
    R.ok('a member sees that money is finance-only, not an empty Money tab', !!(await member.$('#payoutsBody #moneyHidden')));
    await closeDialog(member);
    await openPlace(member, 'overview');
    await toProgram(member);
    R.not(await text(member, '#overviewBody .af-ov-band'), '$', 'and Home shows no unpaid commission figure');
    R.has(await text(member, '#status'), 'You can view Affiliate Studio', 'the page says why the buttons are missing');
    await member.close();

    ran.push(2); }
    // ── join page ─────────────────────────────────────────────────────────
    const calls = [];
    const claimed = new Set();
    const contentItems = [{ id: 'c-old', kind: 'link', link_url: 'https://www.instagram.com/p/old/', caption: 'Old reel', state: 'used', bonus_cents: 2500, currency: 'USD' },
      { id: 'c-offer', kind: 'link', link_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', caption: 'Glove review', state: 'approved', offer_state: 'open', offer_cents: 35000, offer_currency: 'USD' }];
    const uploads = [];
    await suite.context.route('https://storage.invalid/**', (route) => { uploads.push({ method: route.request().method(), type: route.request().headers()['content-type'] }); return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
    // Product seeding: what the rep has asked for so far.
    const seedClaims = [{ id: 's-old', feed_item_id: null, title: 'Rain shell', state: 'purchased', percent: 50, multiple: 3, code: null, email: null, currency: 'USD', paid_cents: 2000, goal_cents: 6000, progress_cents: 3000 }];
    let program = { name: 'Creators', status: 'active', terms_markdown: 'Rule one.\n\n<img src=x onerror="window.__pwned=1">', terms_version: 3, currency: 'USD', commission: { kind: 'percent_of_net', percent: 10, fixed_cents: null } };
    await suite.context.route('**/functions/v1/affiliate-portal', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      calls.push(body);
      const reply = (status, json) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
      if (body.action === 'signin') return reply(200, { status: 'sent_if_eligible', message: 'If that email belongs to an affiliate, a sign-in link is on its way.' });
      if (body.token === 'E'.repeat(43)) {
        if (body.action === 'renew') return reply(200, { status: 'sent_if_eligible', message: 'If this link belongs to an active affiliate, a new one is on its way to the address on file.' });
        return reply(404, { error: 'This link has expired or is no longer valid.', code: 'invalid_link' });
      }
      // A join link gets a real logo address; a portal link gets one outside the bucket, which must not be shown.
      // The brand menu: [] means this link did not reach the rep's own inbox.
      if (body.action === 'brands') return reply(200, { brands: [] });
      // An N link is a rep whose brand has set no store address: a live code,
      // but no link to build from it.
      if (body.token?.startsWith('N') && body.action === 'statement') {
        return reply(200, { brand: 'Brand A', feed: { code: 'PAT10', store_link: null, items: [] },
          statement: { currency: 'USD', totals: { earned_cents: 0, paid_cents: 0, unclaimed_cents: 0, orders: 0, today: '2026-11-09' }, monthly: [], codes: [{ code: 'PAT10', starts_on: '2026-10-01', ends_on: null, status: 'active' }], links: [], payouts: [], affiliate: { status: 'active', display_name: 'Pat', terms_version_accepted: 3, terms_accepted_at: now } } });
      }
      if (body.action === 'resolve' && body.token.startsWith('V')) return reply(200, { purpose: 'preview', preview: true, brand: 'Brand A', brand_logo: LOGO, program, affiliate: { display_name: 'Pat', status: 'active' }, expires_at: now });
      if (body.action === 'resolve') return reply(200, { purpose: body.token.startsWith('P') || body.token.startsWith('N') ? 'portal' : 'signup', brand: 'Brand A', brand_logo: body.token.startsWith('P') ? 'https://evil.test/pixel.png' : LOGO,
        program: body.token.startsWith('F') ? { ...program, terms_file: { name: 'Brand A partnership.pdf', url: 'https://files.invalid/signed/agreement.pdf' } }
          : body.token.startsWith('B') ? { ...program, terms_file: { name: null, url: null } }
          : body.token.startsWith('C') ? { ...program, status: 'closed' } : program, affiliate: { display_name: 'Pat', status: 'invited' }, expires_at: now });
      if (body.action === 'accept') return reply(200, { status: 'active', portal_url: 'https://app.test/v2/affiliates/portal.html?t=' + 'P'.repeat(43), confirmation_email: 'sent', codes_live: ['PAT10'] });
      if (body.action === 'statement') return reply(200, { brand: 'Brand A', photo_url: 'https://photos.invalid/samruns.png', photo_own: false, feed: { code: 'PAT10', store_link: 'https://shop.invalid/discount/PAT10?redirect=%2F', items: [
        { id: 'f1', kind: 'launch', title: 'Spring <b>Drop</b>', event_on: '2099-03-01', note: null, image_url: null, link: 'https://shop.invalid/discount/PAT10?redirect=%2Fcollections%2Fspring', claimed: false, push: [] },
        { id: 'f2', kind: 'launch', title: 'Old drop', event_on: '2026-11-01', note: null, image_url: null, link: 'https://shop.invalid/discount/PAT10?redirect=%2Fcollections%2Fold', claimed: false, push: [] },
        { id: 'f3', kind: 'launch', title: 'Holiday cap', event_on: '2026-11-12', note: 'Limited run.', image_url: 'https://cdn.invalid/cap.jpg', link: 'https://shop.invalid/discount/PAT10?redirect=%2Fproducts%2Fcap', claimed: claimed.has('f3'), push: [{ id: 'g1', title: 'Wool cap', image_url: null, link: null }, { id: 'g2', title: 'Knit beanie', image_url: null, link: null }] },
        { id: 'f4', kind: 'product', title: 'Trail Hat', image_url: null, seedable: true, link: 'https://shop.invalid/discount/PAT10?redirect=%2Fproducts%2Ftrail-hat' },
        { id: 'f5', kind: 'product', title: 'Mystery box', image_url: null, seedable: false, link: null },
        { kind: 'ad', title: 'Mud season', note: 'Grip that holds.', image_url: 'https://cdn.invalid/mud.jpg', link: 'https://shop.invalid/discount/PAT10?redirect=%2Fproducts%2Fmud-shoe' }] }, statement: { currency: 'USD', totals: { earned_cents: 1250, paid_cents: 0, unclaimed_cents: 1250, orders: 2, sales_cents: 12500, today: '2026-11-09' }, monthly: [{ month: '2026-11', orders: 2, amount_cents: 1250 }], codes: [{ code: 'PAT10', starts_on: '2026-10-01', ends_on: '2026-11-09', status: 'active' }, { code: 'PATNEXT', starts_on: '2026-11-10', ends_on: null, status: 'active' }, { code: 'PATOLD', starts_on: '2026-01-01', ends_on: '2026-02-01', status: 'retired' }],
        links: [{ destination_url: 'https://shop.invalid/collections/caps', link: 'https://shop.invalid/discount/PAT10?redirect=%2Fcollections%2Fcaps', starts_on: '2026-10-01', status: 'active' }], payouts: [], affiliate: { status: 'active', terms_version_accepted: 3, terms_accepted_at: now } } });
      if (body.action === 'payout_email') return reply(200, { payout_email: String(body.email || '').trim().toLowerCase() || null });
      if (body.action === 'seeds') return reply(200, { offer: { enabled: true, percent: 50, multiple: 3, refund_days: 14, goal_days: 90 }, claims: seedClaims });
      if (body.action === 'seed_request') {
        seedClaims.unshift({ id: 's' + seedClaims.length, feed_item_id: body.item_id || null, title: body.item_id === 'f4' ? 'Trail Hat' : (body.title || '?'), state: 'requested', percent: 50, multiple: 3 });
        return reply(200, { requested: true, replayed: false, id: 's' + seedClaims.length });
      }
      if (body.action === 'claim') {
        if (body.claim === false) claimed.delete(body.item_id); else claimed.add(body.item_id);
        return reply(200, { claimed: claimed.has(body.item_id) });
      }
      // One order per page, so Show more is exercised the way a long history
      // reaches the page.
      if (body.action === 'orders') {
        const all = [
          { order_id: 'gid://1002', order_number: '#1002', order_day: '2026-11-08', order_value_cents: 9000, earned_cents: 900, paid_cents: 0, approved_cents: 0, payable_from: '2099-01-01', code: 'PAT10',
            entries: [{ kind: 'accrual', amount_cents: 900, memo: null, rate_kind: 'percent_of_net', rate_value: 10, basis_cents: 9000, created_at: now }] },
          { order_id: 'gid://1001', order_number: null, order_day: '2026-11-02', order_value_cents: 4000, earned_cents: 350, paid_cents: 350, approved_cents: 0, payable_from: '2026-12-02', code: 'PAT10',
            entries: [{ kind: 'accrual', amount_cents: 400, memo: null, rate_kind: 'percent_of_net', rate_value: 10, basis_cents: 4000, created_at: now },
                      { kind: 'refund_adjustment', amount_cents: -50, memo: 'partial refund', rate_kind: null, rate_value: null, basis_cents: null, created_at: now }] },
        ];
        const off = Number(body.offset) || 0;
        return reply(200, { orders: all.slice(off, off + 1), total: all.length, limit: 1, offset: off });
      }
      if (body.action === 'photo') return reply(200, body.remove ? { photo_url: null, own: false } : { photo_url: 'https://photos.invalid/me.jpg?v=2', own: true });
      if (body.action === 'apply') return reply(200, { status: 'received' });
      if (body.action === 'program_info') return reply(200, body.program === 'creators' ? { open: true, brand: 'Brand A', brand_logo: LOGO, program: 'Creators', perks: ['10% of every sale', '10% off code for your audience'] } : { open: false });
      // Content (20261117050000): what the rep shared, and the signed upload.
      if (body.action === 'content') return reply(200, { bonus_cents: 2500, currency: 'USD', items: contentItems });
      if (body.action === 'content_start') {
        if (body.kind === 'link') { contentItems.unshift({ id: 'cl' + contentItems.length, kind: 'link', link_url: body.link_url, caption: body.caption || null, state: 'submitted' }); return reply(200, { id: 'cl', state: 'submitted' }); }
        return reply(200, { id: 'cf1', state: 'uploading', upload_url: 'https://storage.invalid/upload/sign/affiliate-content/cf1/content.mp4?token=t' });
      }
      if (body.action === 'content_answer') {
        const it = contentItems.find((x) => x.id === body.id);
        if (it) { it.offer_state = body.accept ? 'accepted' : 'declined'; if (body.accept) { it.state = 'used'; it.bonus_cents = it.offer_cents; it.currency = 'USD'; } }
        return reply(200, { id: body.id, offer_state: it?.offer_state || null });
      }
      if (body.action === 'content_finish') { contentItems.unshift({ id: body.id, kind: 'file', file_type: 'video/mp4', caption: null, state: 'submitted' }); return reply(200, { id: body.id, state: 'submitted' }); }
      return reply(400, { error: 'unexpected' });
    });
    const LOGO = `https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/company-logos/${PROG}/logo-1762758000000.png`;
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await suite.context.route('**/company-logos/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await suite.context.route('https://cdn.invalid/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    await suite.context.route('https://www.paypalobjects.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="24"/>' }));
    await suite.context.route('https://evil.test/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
    if (part === 3) {
    const join = await suite.open('/v2/affiliates/join.html?t=' + 'S'.repeat(43), {}, { ready: () => !!document.getElementById('form') });
    join.on('pageerror', (e) => errors.push(e.message));
    R.ok('the token is removed from the address bar', !(await join.evaluate(() => location.search.includes('t='))))
    R.ok('terms are rendered as text: no element from the brand text', !(await join.evaluate(() => document.querySelector('#terms img'))))
    R.ok('nothing in the terms runs', !(await join.evaluate(() => window.__pwned)))
    R.ok('the affiliate page carries no SILO navigation', !(await join.$('.silo-sidebar, nav.silo-nav, #silo-app')))
    const hero = await text(join, '#hero');
    R.ok('the invitation names the brand and leads with the offer', /Join the .+ partner program/.test(hero) && /\S/.test(await text(join, '#offer')));
    R.has(hero, 'Sign the agreement', 'the three steps say what happens next');
    R.ok('the sign-up page uses the same layout as the apply page', !!(await join.$('.ap-shell .ap-brand #hero')) && !!(await join.$('.ap-card #form')));
    R.ok('a program with no agreement file shows no file row', !(await join.$('#termsDoc')));
    R.eq(await join.evaluate(() => document.querySelector('#hero .ap-mark img.af-logo')?.getAttribute('src')), LOGO, 'the company logo heads the invitation');
    R.eq(await join.evaluate(() => document.querySelector('#hero img.af-logo')?.alt), 'Brand A', 'with the brand name as its text');
    R.ok('the platform terms are linked next to the program terms', !!(await join.$('a[href="/legal/affiliate-terms.html"]')));
    await join.fill('#paypal', 'pat@pay.invalid');
    await join.fill('#signed', 'Pat Trails');
    await join.check('#agree');
    await join.click('#go');
    // innerText, not textContent: the page's own inline script contains the words.
    await join.waitForFunction(() => /You are in/.test(document.body.innerText), null, { timeout: 5000 });
    const doneText = await join.evaluate(() => document.body.innerText);
    const acc = calls.find((c) => c.action === 'accept');
    R.eq(acc?.terms_version, 3, 'acceptance sends the version that was on screen');
    R.eq(acc?.platform_terms_version, 1, 'and the platform terms version');
    R.eq(acc?.signed_name, 'Pat Trails');
    R.eq(acc?.payout_email, 'pat@pay.invalid', 'the PayPal email is asked at signup');
    R.has(doneText.replace(/\s+/g, ' '), 'Your code PAT10 is live', 'a code SILO already made is named, not promised');
    await join.close();
    // The brand's agreement as a PDF (20261119010000): linked to open, and a
    // file that could not be linked blocks the signature.
    const joinF = await suite.open('/v2/affiliates/join.html?t=' + 'F'.repeat(43), {}, { ready: () => !!document.getElementById('form') });
    joinF.on('pageerror', (e) => errors.push(e.message));
    R.eq(await joinF.evaluate(() => document.querySelector('#termsDoc')?.getAttribute('href')), 'https://files.invalid/signed/agreement.pdf', 'the agreement PDF opens from the sign-up page');
    R.has(await text(joinF, '#termsDoc'), 'Brand A partnership.pdf', 'named as the brand uploaded it');
    R.ok('a linked agreement can be signed', await joinF.evaluate(() => !document.getElementById('go').disabled));
    await joinF.close();
    // A rep the brand invited before it closed the program can still sign
    // (20261201180000): closing applications is about new applicants.
    // Ready on anything the page renders, so the refusal is an assertion
    // failure naming the cause rather than a timeout.
    const joinC = await suite.open('/v2/affiliates/join.html?t=' + 'C'.repeat(43), {}, { ready: () => !!document.querySelector('#body')?.textContent.trim() });
    joinC.on('pageerror', (e) => errors.push(e.message));
    R.ok('a closed program still lets an invited rep sign', !!(await joinC.$('#form #go')) && !(await joinC.evaluate(() => document.getElementById('go').disabled)));
    R.not(await joinC.evaluate(() => document.body.innerText), 'not taking new partners', 'and is not turned away');
    await joinC.close();
    const joinB = await suite.open('/v2/affiliates/join.html?t=' + 'B'.repeat(43), {}, { ready: () => !!document.getElementById('form') });
    joinB.on('pageerror', (e) => errors.push(e.message));
    R.ok('an agreement that did not load cannot be signed', await joinB.evaluate(() => document.getElementById('go').disabled));
    R.has(await text(joinB, '#termsDoc'), 'did not load', 'and says so');
    await joinB.close();

    // ── portal page ───────────────────────────────────────────────────────
    const portal = await suite.open('/v2/affiliates/portal.html?t=' + 'P'.repeat(43), {}, { ready: () => !document.getElementById('kpis').hidden });
    R.has(await text(portal, '#kpis'), '$12.50', 'the portal shows earnings in the program currency');
    R.has(await text(portal, '#body'), 'PAT10', 'the portal lists the affiliate code');
    const kp = await text(portal, '#kpis');
    R.has(kp, 'Sales you drove', 'the portal shows the sales the rep drove');
    R.has(kp, '$125.00', 'in the program currency');
    R.has(kp, '10% of each order', 'Earned says what it is a share of');
    const states = await portal.$$eval('.af-chip', (cs) => Object.fromEntries(cs.map((c) => [c.querySelector('.af-chip-code').textContent, c.querySelector('[data-code-state]')?.textContent])));
    // The company's day is Nov 9 (its evening is already Nov 10 in UTC): a code
    // ending Nov 9 still works and one starting Nov 10 has not started.
    R.eq(states, { PAT10: 'Active', PATNEXT: 'Starts 2026-11-10', PATOLD: 'Ended' }, 'each code says whether it works at checkout, on the company\'s own day');
    // The rep's photo: the one SILO found, which they can change or remove.
    R.ok('the portal shows the photo SILO found for the rep', !!(await portal.$('#meCard img[src="https://photos.invalid/samruns.png"]')));
    R.has(await text(portal, '#meCard'), 'We found this photo', 'and says where it came from');
    await suite.context.route('https://photos.invalid/me.jpg?v=2', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO_PNG }));
    await portal.setInputFiles('#meFile', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGP4z8AARww4OQD1MQv1NXv7ggAAAABJRU5ErkJggg==', 'base64') });
    await portal.waitForFunction(() => !!document.querySelector('#meCard img[src="https://photos.invalid/me.jpg?v=2"]'), null, { timeout: 5000 }).catch(() => {});
    const up = calls.filter((c) => c.action === 'photo' && c.image);
    R.ok('a picked photo is sent once, as a square JPEG the page made', up.length === 1 && up[0].image.startsWith('/9j/') && up[0].token === 'P'.repeat(43) && !('affiliate_id' in up[0]));
    R.ok('the card shows the new photo', !!(await portal.$('#meCard img[src="https://photos.invalid/me.jpg?v=2"]')));
    await tab(portal, 'profile');
    await portal.click('#meRemove');
    await portal.waitForFunction(() => (document.getElementById('meCard')?.textContent || '').includes('Add photo'), null, { timeout: 5000 }).catch(() => {});
    R.ok('removing asks the portal to remove it', calls.some((c) => c.action === 'photo' && c.remove === true));
    R.ok('a removed photo leaves the initial', !(await portal.$('#meCard img')) && (await text(portal, '#meCard')).includes('Add photo'));
    await tab(portal, 'home');
    const fb = await text(portal, '#body');
    R.has(fb, 'Share and earn', 'the portal shows what the brand shared');
    R.has(fb, 'Spring <b>Drop</b>', 'shared titles are text, never markup');
    R.ok('no element is built from a shared title', !(await portal.$('#body b')));
    const copies = await portal.$$eval('#hero [data-copy], #body [data-copy]', (b) => b.map((x) => x.dataset.copy));
    R.eq(copies.length, 7, 'a copy button for the store link, each upcoming drop, each shared item, the saved link and the ad\'s caption');
    const cal = await portal.$$eval('#calendar [data-cal-date]', (rows) => rows.map((r) => r.dataset.cal_date || r.getAttribute('data-cal-date')));
    R.eq(cal, ['2026-11-12', '2099-03-01'], 'the calendar lists upcoming drops soonest first, past ones left off (company day)');
    R.ok('a drop within a week is marked', !!(await portal.$('#calendar [data-cal-date="2026-11-12"].is-soon')) && !(await portal.$('#calendar [data-cal-date="2099-03-01"].is-soon')));
    R.ok('drops sit in the calendar, not the tile grid', !(await portal.$('#feed [data-kind="launch"]')));
    // Claiming a drop: a hand up, which the brand sees. Nothing about it is
    // paid or exclusive, and it hands over NO product list (Blake,
    // 2026-12-11): a launch's attached products are a plan, often not in the
    // store, so the rep got names they could neither open nor ask for.
    // Everything actionable is a shared product in Share and earn below.
    R.ok('each upcoming drop can be claimed', (await portal.$$('#calendar [data-claim]')).length === 2);
    await portal.click('#calendar [data-cal-item="f3"] [data-claim]');
    await portal.waitForFunction(() => /Claimed/.test(document.querySelector('#calendar [data-cal-item="f3"] [data-claim]')?.textContent || ''), null, { timeout: 5000 });
    const claimCall = calls.filter((c) => c.action === 'claim').pop();
    R.eq([claimCall?.item_id, claimCall?.claim], ['f3', true], 'the claim names the drop and is sent as a claim');
    R.has(await text(portal, '#calendar [data-cal-item="f3"] [data-claim]'), 'Claimed', 'and the button says so');
    const claimedRow = await text(portal, '#calendar [data-cal-item="f3"]');
    R.ok('a claimed drop lists no products', !claimedRow.includes('Wool cap') && !claimedRow.includes('Knit beanie'));
    await portal.click('#calendar [data-cal-item="f3"] [data-claim]');
    await portal.waitForFunction(() => /in$/.test((document.querySelector('#calendar [data-cal-item="f3"] [data-claim]')?.textContent || '').trim()), null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'claim').pop()?.claim, false, 'pressing it again takes the hand down');
    // The rep's own orders: their side of each one, never the customer's.
    await portal.waitForFunction(() => (document.getElementById('ordersCard')?.textContent || '').includes('#1002'), null, { timeout: 5000 });
    const ords = await text(portal, '#ordersCard');
    R.has(ords, '$9.00', 'an order shows what the rep earned on it');
    R.has(ords, 'pending · refund window ends 2099-01-01', 'and why it is not paid yet: the refund window');
    R.has(ords, 'Pending: the refund window is still open', 'the three states are explained once');
    R.ok('an order opens onto the lines behind it', !!(await portal.$('#ordersCard details.af-ord-row')));
    await tab(portal, 'earnings');
    await portal.click('#ordersCard details.af-ord-row > summary');
    R.has(await text(portal, '#ordersCard details.af-ord-row[open]'), '10% of $90.00', 'the drill-down says how the commission was worked out');
    R.eq((await portal.$$('#ordersCard .af-ord-row')).length, 1, 'a long history pages, rather than arriving at once');
    await portal.click('#ordMore');
    await portal.waitForFunction(() => document.querySelectorAll('#ordersCard .af-ord-row').length === 2, null, { timeout: 5000 });
    const ords2 = await text(portal, '#ordersCard');
    R.has(ords2, 'partial refund', 'a refund on an order is shown as its own line');
    R.has(await text(portal, '#ordersCard [data-order="gid://1001"] summary'), 'paid', 'a paid order says paid');
    R.ok('an order the rep opened stays open when more arrive', !!(await portal.$('#ordersCard .af-ord-row[open]')));
    R.has(ords2, '#1001', 'an order with no shop number is numbered from its id');
    R.ok('and the raw store id is not shown', !(await text(portal, '#ordersCard')).includes('gid://'));
    R.ok('the portal never asks for customer data', !calls.some((c) => c.action === 'orders' && ('customer' in c)));
    // The shot is taken with a drop claimed, which is what the calendar looks like in use.
    await tab(portal, 'home');
    await portal.click('#calendar [data-cal-item="f3"] [data-claim]');
    await portal.waitForFunction(() => /Claimed/.test(document.querySelector('#calendar [data-cal-item="f3"] [data-claim]')?.textContent || ''), null, { timeout: 5000 });
    if (process.env.PORTAL_SHOT) { await portal.setViewportSize({ width: 1280, height: 900 }); await portal.screenshot({ path: process.env.PORTAL_SHOT, fullPage: true }); await portal.setViewportSize({ width: 390, height: 844 }); await portal.screenshot({ path: process.env.PORTAL_SHOT.replace('.png', '-phone.png'), fullPage: true }); }
    R.ok('an ad\'s caption can be copied to repost', copies.includes('Grip that holds.'));
    R.has(fb, 'Ads to repost', 'shared ads have their own section');
    R.ok('a shared ad shows its picture, with a way to save it', !!(await portal.$('#body .af-media img[src="https://cdn.invalid/mud.jpg"]')) && !!(await portal.$('#body a[href="https://cdn.invalid/mud.jpg"][download]')));
    // A link is a button to copy and one to open, not a line of text.
    R.ok('a link to a store page is the code link', copies.includes('https://shop.invalid/discount/PAT10?redirect=%2Fcollections%2Fcaps'));
    R.ok('and it can be opened', !!(await portal.$('#body a.bcn-btn[href="https://shop.invalid/discount/PAT10?redirect=%2Fcollections%2Fcaps"]')));
    R.ok('no raw address is left for the rep to select by hand', !(await portal.$('#body .af-links .af-copy')));
    R.ok('the portal says the link carries the code', /Your code\s*PAT10\s*is applied at checkout/.test(await text(portal, '#hero')));
    R.has(await text(portal, '#hero'), 'Hi Pat', 'the portal greets the affiliate');
    R.ok('a logo address outside the logo bucket is never shown; the initial is', !(await portal.$('#mark img')) && (await text(portal, '#mark .af-badge')) === 'B');
    // A link that did not come from the rep's own inbox opens one brand only.
    // The page says how to get the rest, instead of hiding the menu silently.
    await portal.waitForSelector('#switch #switchBtn', { timeout: 5000 });
    R.eq(await text(portal, '#switch'), 'Switch brand', 'a link from the brand’s team offers a way to switch');
    await portal.click('#switchBtn');
    await portal.waitForSelector('#signin #siEmail', { timeout: 5000 });
    R.has(await text(portal, '#body'), 'came from your brand’s team', 'and says why the menu is not there');
    R.ok('switching asks for the email, never sends a link on its own', !calls.some((c) => c.action === 'signin' || c.action === 'switch'));
    await portal.close();

    // ── portal: product seeding ───────────────────────────────────────────
    // A rep asks for a product the brand SHARED at the seeding price; the
    // brand approves anything else before a code exists.
    const seedPage = await suite.open('/v2/affiliates/portal.html?t=' + 'P'.repeat(43), {}, { ready: () => !document.getElementById('kpis').hidden });
    seedPage.on('pageerror', (e) => errors.push(e.message));
    R.has(await text(seedPage, '#feed'), 'Get it 50% off', 'a shared product can be asked for at the seeding price');
    // 20261210220000. Blake: seeding "should only come from the 'shared side'
    // of products, not products in a launch container". Since 2026-12-11 a
    // launch card carries no products at all, so there is nothing under one to
    // offer and nothing to name.
    R.ok('a launch product is not offered at the seeding price', !(await seedPage.$('#calendar [data-cal-item="f3"] [data-seed]')));
    const seedCal = await text(seedPage, '#calendar');
    R.ok('and nothing under a launch carries the offer', !seedCal.includes('Get it 50% off'));
    R.ok('nor a product name', !seedCal.includes('Wool cap') && !seedCal.includes('Knit beanie'));
    // Nor a shared product with no store page behind it: the database refuses
    // such a request, so offering it would only return an error.
    R.ok('a shared product with no store page is not offered either', !(await seedPage.$('#feed [data-seed="f5"]')));
    R.has(await text(seedPage, '#seedCard'), '$30.00 / $60.00', 'progress is shown against 3x what they paid');
    R.has(await text(seedPage, '#seedCard'), 'sell 3× what you paid', 'the terms are one line');
    await seedPage.click('#feed [data-seed="f4"]');
    await seedPage.waitForFunction(() => !document.querySelector('#feed [data-seed="f4"]'), null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'seed_request').pop()?.item_id, 'f4', 'the request names the product the rep pressed');
    R.has(await text(seedPage, '#feed'), 'Waiting for the brand', 'the button becomes its state, in place');
    R.has(await text(seedPage, '#seedCard'), 'Trail Hat', 'and it is listed under Your products');
    R.ok('a product cannot be typed in: only what the brand shared is asked for', !(await seedPage.$('#seedCard input, #seedAsk, #seedTitle')));
    // Where the rep gets paid: right under their photo, shown as their
    // PayPal account once set, with the field only while changing it.
    const tabs = await seedPage.$$eval('#tabs [data-tab]', (b) => b.map((x) => x.textContent));
    R.eq(tabs, ['Home', 'Earnings', 'Products', 'Posts', 'Profile', 'Support'], 'the portal is tabs, with Profile and Support');
    R.ok('one tab shows at a time', (await seedPage.$$eval('[data-panel]', (p) => p.filter((x) => !x.hidden).length)) === 1);
    await tab(seedPage, 'profile');
    const prof = await seedPage.evaluate(() => [...document.querySelectorAll('[data-panel="profile"] h2')].map((h) => h.textContent));
    R.eq(prof, ['Where you get paid', 'Your photo'], 'Profile holds where they get paid and their photo');
    await tab(seedPage, 'support');
    R.has(await text(seedPage, '[data-panel="support"]'), 'reply to any email from Brand A', 'Support names the brand');
    R.ok('it carries the PayPal mark', !!(await seedPage.$('#payEmailCard img.af-pay-mark[alt="PayPal"]')));
    await tab(seedPage, 'profile');
    await seedPage.fill('#payEmail', 'Pat@Pay.Invalid');
    await seedPage.press('#payEmail', 'Enter');
    await seedPage.waitForSelector('#payEmailCard .af-pay-email', { timeout: 5000 });
    R.eq(await text(seedPage, '#payEmailCard .af-pay-email'), 'pat@pay.invalid', 'once saved it reads as the connected account');
    R.ok('with no open field', !(await seedPage.$('#payEmail')));
    await seedPage.click('#payEmailEdit');
    R.eq(await seedPage.inputValue('#payEmail'), 'pat@pay.invalid', 'Change opens the field with the address on file');
    await seedPage.close();

    // ── portal: add to home screen (Blake 2026-11-17) ─────────────────────
    const inst = await suite.open('/v2/affiliates/portal.html?t=' + 'P'.repeat(43), {}, { ready: () => !document.getElementById('kpis').hidden });
    inst.on('pageerror', (e) => errors.push(e.message));
    R.ok('a computer is not offered a home screen', !(await inst.$('#afInstall')));
    R.ok('the manifest opens the portal WITH the rep\'s link', await inst.evaluate(() => {
      const h = document.querySelector('link[rel="manifest"]')?.href || '';
      const m = JSON.parse(decodeURIComponent(h.replace(/^data:application\/manifest\+json,/, '')));
      return m.start_url.endsWith('/v2/affiliates/portal.html?t=' + 'P'.repeat(43)) && m.display === 'standalone' && m.name === 'Brand A affiliate';
    }));
    await inst.evaluate(async () => {
      Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1' });
      const m = await import('/v2/affiliates/install.js');
      await m.setupInstall({ token: 'P'.repeat(43), brand: 'Brand A', logo: null, mount: document.getElementById('install') });
    });
    R.has(await text(inst, '#install'), 'Get the Brand A app', 'a phone is offered the app, in the brand\'s name');
    R.eq(new URL(inst.url()).searchParams.get('t'), null, 'the link is not in the address bar until asked');
    await inst.click('#afInstallGo');
    R.has(await text(inst, '#afInstallSheet'), 'Add to Home Screen', 'iPhone gets the Safari steps');
    R.eq(new URL(inst.url()).searchParams.get('t'), 'P'.repeat(43), 'and the address Safari saves carries the rep\'s link');
    await inst.click('#afSheetOk');
    await inst.click('#afInstallX');
    R.ok('Not now hides it', !(await inst.$('#afInstall')));
    await inst.close();

    // ── portal: content for the brand ─────────────────────────────────────
    const ctPage = await suite.open('/v2/affiliates/portal.html?t=' + 'P'.repeat(43), {}, { ready: () => !!document.getElementById('contentCard') });
    ctPage.on('pageerror', (e) => errors.push(e.message));
    const cc = await text(ctPage, '#contentCard');
    R.has(cc, 'Picked content earns $25.00', 'the portal says what picked content earns');
    R.has(cc, '+$25.00', 'a picked piece shows its bonus');
    await tab(ctPage, 'content');
    await ctPage.fill('#ctLink', 'https://www.tiktok.com/@pat/video/1');
    await ctPage.fill('#ctCaption', 'Cage drill');
    await ctPage.click('#ctLinkGo');
    await ctPage.waitForFunction(() => /Cage drill/.test(document.getElementById('contentCard')?.textContent || ''), null, { timeout: 5000 });
    const sl = calls.filter((c) => c.action === 'content_start').pop();
    R.eq([sl.kind, sl.link_url, sl.caption], ['link', 'https://www.tiktok.com/@pat/video/1', 'Cage drill'], 'a link is shared with its caption');
    await ctPage.setInputFiles('#ctFile', { name: 'reel.mp4', mimeType: 'video/mp4', buffer: Buffer.from('fake video bytes') });
    await ctPage.waitForFunction(() => /Uploaded/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
    const sf = calls.filter((c) => c.action === 'content_start').pop();
    R.eq([sf.kind, sf.file_type, sf.file_bytes], ['file', 'video/mp4', 16], 'the file is announced by type and size, never sent through the function');
    R.eq(uploads.map((u) => [u.method, u.type]), [['PUT', 'video/mp4']], 'the file goes straight to the signed upload address');
    R.eq(calls.filter((c) => c.action === 'content_finish').pop()?.id, 'cf1', 'and the upload is finished only after it landed');
    // An offer for one post (20261125230000): named, and answered by a press.
    R.has(await text(ctPage, '#contentCard'), 'offers $350.00 to use this post', 'the portal shows the brand\'s offer for that post');
    await ctPage.click('#contentCard button[data-offer="c-offer"][data-yes="1"]');
    await ctPage.waitForFunction(() => /Accepted/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'content_answer').map((c) => [c.id, c.accept, c.offer_cents]), [['c-offer', true, 35000]], 'Accept answers that one offer, yes, at the price shown');
    R.ok('an accepted offer is no longer offered', !(await ctPage.$('#contentCard button[data-offer]')));
    await ctPage.setInputFiles('#ctFile', { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') });
    R.has(await text(ctPage, '#status'), 'Upload a photo or a video', 'other files are refused before anything is sent');
    await ctPage.close();

    // A rep with a live code whose brand has no store address: the banner
    // names the code they can use and the real gap, not a missing code.
    const nostore = await suite.open('/v2/affiliates/portal.html?t=' + 'N'.repeat(43), {}, { ready: () => !document.getElementById('kpis').hidden });
    const nh = await text(nostore, '#hero');
    R.ok('the banner says the code is live', /Your code\s*PAT10\s*is live/.test(nh));
    R.has(nh, 'sets its store address', 'and that the store address is what the link is waiting on');
    R.ok('it never claims there is no code', !nh.includes('once you have a code'));
    await nostore.close();
    const expiredPortal = await suite.open('/v2/affiliates/portal.html?t=' + 'E'.repeat(43), {}, { ready: () => !!document.getElementById('renew') });
    await expiredPortal.click('#renew');
    await expiredPortal.waitForFunction(() => !document.getElementById('status').hidden, null, { timeout: 5000 });
    R.has(await text(expiredPortal, '#status'), 'If this link belongs to an active affiliate', 'renewal never confirms whose link it was');
    R.ok('an expired link also offers email sign-in', !!(await expiredPortal.$('#signin #siEmail')));
    await expiredPortal.close();
    // View as rep: a V link is a staff preview of Pat's portal.
    {
      const V = 'V'.repeat(43);
      const before = calls.length;
      const pv = await suite.open('/v2/affiliates/portal.html?view=rep&t=' + V, {}, { ready: () => !document.getElementById('kpis').hidden });
      pv.on('pageerror', (e) => errors.push(e.message));
      await pv.waitForTimeout(400);
      R.has(await text(pv, '#previewBar'), 'Viewing as Pat, read-only', 'a preview says whose portal and that it is read-only');
      R.ok('a preview shows the rep\'s real numbers', /12\.50/.test(await text(pv, '#kpis')));
      R.ok('nothing that changes anything can be pressed', await pv.evaluate(() => {
        const claim = document.querySelector('[data-claim]');
        return !!claim && claim.disabled && [...document.querySelectorAll('[data-claim], [data-seed], #payEmailEdit, #payEmailSave, #meRemove, #ctLinkGo, #ctFile, #meFile')].every((b) => b.disabled);
      }));
      R.ok('reading still works: tabs and copy', await pv.evaluate(() => [...document.querySelectorAll('[data-tab], [data-copy]')].every((b) => !b.disabled)));
      const mine = calls.slice(before).filter((c) => c.token === V);
      R.ok('a preview never asks for the rep\'s other brands', !mine.some((c) => c.action === 'brands' || c.action === 'switch'));
      R.ok('a preview never offers add to home screen', !(await pv.evaluate(() => (document.getElementById('install')?.textContent || '').trim())));
      R.ok('a preview keeps its link apart from a rep\'s own', await pv.evaluate(() => { try { return sessionStorage.getItem('silo_affiliate_portal') === null && !!sessionStorage.getItem('silo_affiliate_portal_preview'); } catch { return false; } }));
      await pv.close();
      const plain = await suite.open('/v2/affiliates/portal.html?t=' + V, {}, { ready: () => !!document.getElementById('signin') || !document.getElementById('kpis').hidden });
      R.ok('a preview link on the rep page draws nothing of theirs', !!(await plain.$('#signin')) && await plain.evaluate(() => document.getElementById('kpis').hidden));
      await plain.close();
      const wrong = await suite.open('/v2/affiliates/portal.html?view=rep&t=' + 'P'.repeat(43), {}, { ready: () => /preview has ended/.test(document.body.textContent || '') || !document.getElementById('kpis').hidden });
      R.ok('a rep\'s own link is never shown as a preview', /preview has ended/.test(await text(wrong, '#body')) && await wrong.evaluate(() => document.getElementById('kpis').hidden));
      await wrong.close();
      const ended = await suite.open('/v2/affiliates/portal.html?view=rep&t=' + 'E'.repeat(43), {}, { ready: () => /preview has ended/.test(document.body.textContent || '') || !!document.getElementById('renew') });
      R.ok('an ended preview offers no renewal or sign-in', /preview has ended/.test(await text(ended, '#body')) && !(await ended.$('#renew')) && !(await ended.$('#signin')));
      await ended.close();
    }
    const signin = await suite.open('/v2/affiliates/portal.html', {}, { ready: () => !!document.getElementById('signin') });
    signin.on('pageerror', (e) => errors.push(e.message));
    await signin.fill('#siEmail', 'pat@creator.invalid');
    await signin.click('#siGo');
    await signin.waitForFunction(() => !document.getElementById('status').hidden, null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'signin').pop()?.email, 'pat@creator.invalid', 'a rep without a link signs in with their email');
    R.has(await text(signin, '#status'), 'If that email belongs to an affiliate', 'sign-in never confirms whose email it is');
    await signin.close();

    // ── company logo upload (Settings -> Company) ─────────────────────────
    const coTables = {
      entities: [{ id: CO, title: 'Brand A', entity_key: 'brand-a', created_at: now }],
      company_settings: [{ company_entity_id: CO, business_timezone: 'America/Los_Angeles', default_currency: 'USD', logo_url: null }],
      entity_memberships: [{ entity_id: CO, user_id: 'test-user', role: 'owner_admin' }],
      supported_business_timezones: [{ tz_name: 'America/Los_Angeles', is_supported: true }],
    };
    const settings = await suite.open('/v2/settings-company.html', coTables, { ready: () => !document.getElementById('btnLogo').disabled });
    R.eq(await text(settings, '#logoPreview .ws-logo-initial'), 'B', 'without a logo the initial shows, as on the affiliate pages');
    await settings.setInputFiles('#logoFile', { name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await settings.waitForFunction(() => !!document.querySelector('#logoPreview img'), null, { timeout: 5000 });
    const lastLogo = (page) => page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'company_settings' && q._op === 'update' && 'logo_url' in (q.patch || {})).pop()?.patch.logo_url);
    const saved = await lastLogo(settings);
    R.ok('the logo is saved under this company\'s own folder, with a fresh name', new RegExp(`#${CO}/logo-[0-9]{13}\\.png$`).test(String(saved)));
    R.ok('a replace and a remove are offered once a logo is set', (await text(settings, '#btnLogo')) === 'Replace logo' && !(await settings.$eval('#btnLogoRemove', (b) => b.hidden)));
    await settings.click('#btnLogoRemove');
    await settings.waitForFunction(() => !document.querySelector('#logoPreview img'), null, { timeout: 5000 });
    R.eq(await lastLogo(settings), null, 'remove clears the saved logo');
    await settings.close();
    const viewer = await suite.open('/v2/settings-company.html', { ...coTables, entity_memberships: [{ entity_id: CO, user_id: 'test-user', role: 'admin' }] },
      { ready: () => /Only a workspace owner can change the logo/.test(document.getElementById('logoHint').textContent) });
    R.ok('only an owner is offered the upload', await viewer.$eval('#btnLogo', (b) => b.disabled));
    await viewer.close();

    ran.push(3); }
    if (part === 4) {
    // ── the PayPal rail (20261113040000) ──────────────────────────────────
    // The page's job here is to never offer a second payment for the same
    // commission. The database refuses one anyway; the UI must not invite it.
    const PP = '66666666-6666-4666-8666-666666666666';
    const ppProgram = [{ ...tables.affiliate_programs[0], payout_method: 'paypal_payouts' }];
    const ppPayout = [{ id: PP, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, status: 'approved', method: 'paypal_payouts', amount_cents: 500, currency: 'USD', item_count: 1, created_at: now, approved_at: now }];
    const ppRpc = { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true };

    const ppOff = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout }, { ready, rpc: ppRpc });
    ppOff.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppOff);
    await ppOff.click('#tabs [data-tab="payouts"]');
    const offText = await text(ppOff, '#payoutsBody');
    R.has(offText, 'Connect PayPal', 'an unconnected program is asked to connect');
    R.ok('no Send button before PayPal is connected', !(await ppOff.$('#payoutsBody [data-act="pp-send"]')));
    // The credentials are typed in a dialog since 2026-12-03, so the page
    // itself carries the state and the button, and the form it opens carries
    // the fields and the links.
    R.ok('setup is not a card parked in the middle of Money', !(await ppOff.$('#payoutsBody .af-ppc')) && !!(await ppOff.$('#payAcct')));
    if (process.env.PP_SHOT) { await ppOff.setViewportSize({ width: 1280, height: 1000 }); await (await ppOff.$('#payoutsBody')).screenshot({ path: process.env.PP_SHOT }); }
    const voidOpener = `#payoutsBody [data-act="payout-void-open"][data-id="${PP}"]`;
    R.ok('void starts as one button, no reason box showing', !(await ppOff.isVisible(`#vr-${PP}`)) && await ppOff.isVisible(voidOpener));
    // Something typed elsewhere ON Money, to prove opening Void redraws those
    // two nodes and not the tab.
    await ppOff.fill('#ovmFrom', '2026-11-01');
    await ppOff.click(voidOpener);
    R.ok('pressing Void opens the reason box', await ppOff.isVisible(`#vr-${PP}`));
    await ppOff.click(`#payoutsBody [data-act="payout-void-close"][data-id="${PP}"]`);
    R.ok('Cancel closes it and brings the Void button back', !(await ppOff.isVisible(`#vr-${PP}`)) && await ppOff.isVisible(voidOpener));
    R.ok('opening and cancelling Void keeps what was typed elsewhere on Money', (await ppOff.inputValue('#ovmFrom')) === '2026-11-01');
    R.has(offText, 'Connect PayPal first', 'and the payout says why it cannot be sent');
    // The credentials themselves are typed in a dialog since 2026-12-03, so
    // the page carries the state and the button, and the form it opens
    // carries the fields and the links.
    await ppOff.click('#payoutsBody [data-act="pp-connect-open"]');
    await ppOff.waitForSelector('#ppId', { timeout: 5000 });
    const ppForm = await text(ppOff, '#afDialogBody');
    R.ok('with somewhere to get Payouts access', !!(await ppOff.$('#afDialogBody a[href*="payoutsweb/landing"]')));
    R.ok('setup offers no Sandbox choice (live only)', !(await ppOff.$('#ppEnv')) && !/sandbox/i.test(ppForm) && !/sandbox/i.test(offText));
    await closeDialog(ppOff);
    await ppOff.close();

    // Invited, never signed up, then ended (Quintin, Blake 2026-11-18: "there is
    // no resend button"): his own card offers the invite again; a signed-up
    // affiliate's card does not.
    {
      const QA = 'aaaaaaaa-0000-4000-8000-00000000e0d0';
      const endTables = { ...tables,
        affiliate_prospects: [...tables.affiliate_prospects, { id: 'p-end', company_entity_id: CO, program_id: PROG, display_name: 'Quin Ended', platform: 'instagram', handle: '@quinend', contact_email: 'quinend@creator.invalid', source: 'manual', collected_at: now, evidence: { found_via: 'met at a tournament' }, status: 'invited', affiliate_id: QA }],
        affiliates: [...tables.affiliates, { id: QA, company_entity_id: CO, program_id: PROG, display_name: 'Quin Ended', contact_email: 'quinend@creator.invalid', status: 'terminated', terms_accepted_at: null, created_at: now, from_prospect_id: 'p-end' }] };
      const endPage = await suite.open('/v2/affiliates/index.html', endTables, { ready, rpc: { can_manage_affiliate_programs: true } });
      endPage.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(endPage);
      await endPage.click('#tabs [data-tab="people"]');
      R.ok('an ended affiliate is archived out of the current list', !(await text(endPage, '#affiliatesBody')).includes('Quin Ended'));
      R.has(await text(endPage, '#affiliatesBody [data-act="aff-filter"][data-f="ended"]'), '1', 'the Ended chip counts the archived affiliate');
      // The code form is a modal now (Blake 2026-11-20): while it is open it
      // covers the page, and closing it drops what was half typed rather than
      // leaving a stale form behind a list the person has since changed.
      await toAffiliates(endPage);
      await affClick(endPage, '[data-act="aff-tool"][data-k="code"]');
      await endPage.fill('#cCode', 'DRAFT25'); await endPage.fill('#cPct', '25');
      R.ok('the code form opens over the page, not at the top of the list', await endPage.evaluate(() => document.getElementById('afDialog')?.open === true));
      await endPage.click('#afDialogBody [data-act="dialog-close"]');
      await endPage.waitForFunction(() => document.getElementById('afDialog')?.open !== true, null, { timeout: 5000 });
      await toAffiliates(endPage);
      await endPage.click('#affiliatesBody [data-act="aff-filter"][data-f="ended"]');
      R.has(await text(endPage, '#affiliatesBody'), 'Quin Ended', 'Ended shows the archived affiliate');
      R.ok('closing the form drops what was half typed', !(await endPage.$('#cCode')));
      R.ok('an ended, never-signed-up affiliate can be invited again from their card', await affHas(endPage, '[data-act="invite-send"][data-id="p-end"]'));
      await toAffiliates(endPage);
      await endPage.click('#affiliatesBody [data-act="aff-filter"][data-f="current"]');
      R.ok('a signed-up affiliate gets no invite button', !(await affHas(endPage, '[data-act="invite-send"][data-id="p1"]')));
      await toDiscovery(endPage);
      await endPage.click('#prospectsBody [data-f="approved"]').catch(() => {});
      await toTiles(endPage);
      R.has(await text(endPage, '#prospectsBody'), 'found via met at a tournament', 'a saved "where found" note is shown on the creator card');
      await endPage.close();
    }

    // A new program sees the steps to its first invite on Home, and only the
    // next one carries a button (Blake 2026-11-18).
    {
      const fresh = await suite.open('/v2/affiliates/index.html', { ...tables, affiliates: [], affiliate_prospects: [], affiliate_codes: [] }, { ready, rpc: { can_manage_affiliate_programs: true } });
      fresh.on('pageerror', (e) => errors.push(e.message));
      await toProgram(fresh);
      await fresh.waitForSelector('#firstInvite', { timeout: 5000 });
      const fi = await text(fresh, '#firstInvite');
      R.has(fi, 'Get to your first invite', 'Home shows the setup checklist before anyone is invited');
      R.has(fi, 'Connect your Shopify store', 'starting with the store');
      const nextStep = await fresh.evaluate(() => [...document.querySelectorAll('#firstInvite [data-setup-step]')].filter((r) => r.querySelector('.bcn-btn')).map((r) => r.textContent));
      R.eq(nextStep.length, 1, 'only the next step has a button');
      R.ok('and it is the first step not done', /Add your first creator/.test(nextStep[0] || '') || /website/.test(nextStep[0] || ''));
      await fresh.close();
    }
    {
      const has = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true } });
      await toProgram(has);
      await has.waitForSelector('#overviewBody .af-ov-metrics', { timeout: 5000 });
      R.ok('the checklist is gone once someone was invited', !(await has.$('#firstInvite')));
      await has.close();
    }

    // One status line per affiliate with the next step on it (Blake
    // 2026-11-18: "invite sent, accepted, code active, or code failed").
    {
      const QS = 'aaaaaaaa-0000-4000-8000-00000000e0d1';
      const stTables = { ...tables,
        affiliate_prospects: [...tables.affiliate_prospects, { id: 'p-stuck', company_entity_id: CO, program_id: PROG, display_name: 'Sam Stuck', platform: 'instagram', handle: '@samstuck', contact_email: 'sam@typo.invalid', source: 'manual', collected_at: now, evidence: {}, status: 'invited', affiliate_id: QS }],
        affiliates: [...tables.affiliates, { id: QS, company_entity_id: CO, program_id: PROG, display_name: 'Sam Stuck', contact_email: 'sam@typo.invalid', status: 'invited', terms_accepted_at: null, created_at: now, from_prospect_id: 'p-stuck' }],
        affiliate_notifications: [{ id: 'n-stuck', company_entity_id: CO, program_id: PROG, affiliate_id: QS, kind: 'signup_invite', to_email: 'sam@typo.invalid', status: 'failed', reason: 'address bounced', created_at: now }],
        affiliate_codes: [...tables.affiliate_codes.filter((c) => c.affiliate_id !== AFF), { id: 'c-wait', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PATWAIT', starts_on: '2026-11-10', ends_on: null, status: 'pending', discount_percent: 10 }] };
      const st = await suite.open('/v2/affiliates/index.html', stTables, { ready, rpc: { can_manage_affiliate_programs: true } });
      st.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(st);
      await st.click('#tabs [data-tab="people"]');
      await st.waitForFunction(() => (document.getElementById('affiliatesBody')?.textContent || '').includes('Sam Stuck'), null, { timeout: 5000 });
      const body = await text(st, '#affiliatesBody');
      R.has(body, 'Invite not delivered', 'a bounced invite shows on the affiliate');
      R.has(body, 'address bounced', 'with the reason');
      R.ok('with Resend right there', !!(await st.$('#affiliatesBody .af-step [data-act="invite-send"][data-id="p-stuck"]')));
      R.has(body, 'Code PATWAIT not in Shopify yet', 'a code that was not made shows as failed');
      R.ok('with Retry code for that code', !!(await st.$('#affiliatesBody .af-step [data-act="code-make"][data-id="c-wait"]')));
      R.has(body, 'Signed up', 'a signed-up affiliate says so');
      await toAffiliates(st);
      await st.click('#affiliatesBody .af-step [data-act="prospect-edit"][data-id="p-stuck"]');
      await st.waitForSelector('#epEmail', { timeout: 5000 });
      await st.fill('#epEmail', 'sam@fixed.invalid');
      await st.click('[data-act="prospect-save"]');
      await st.waitForFunction(() => /Resend the invite/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const upd = await st.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliates' && q._op === 'update').pop());
      R.eq(upd?.patch?.contact_email, 'sam@fixed.invalid', 'Fix email updates the invited affiliate too, so the resend reaches the new address');
      await st.close();
    }

    // Approved, link sent, not signed up: the rep is next, not us (Blake
    // 2026-11-25). Someone who APPLIED reads "approved"; someone we reached
    // out to reads "invited". No button on the row; Resend is in the menu.
    {
      const QA = 'aaaaaaaa-0000-4000-8000-00000000e0d2';
      const QO = 'aaaaaaaa-0000-4000-8000-00000000e0d3';
      const apTables = { ...tables,
        affiliate_prospects: [...tables.affiliate_prospects, { id: 'p-app', company_entity_id: CO, program_id: PROG, display_name: 'Bo Applied', platform: 'instagram', handle: '@boapplied', contact_email: 'bo@x.invalid', source: 'applied', collected_at: now, evidence: {}, status: 'invited', affiliate_id: QA }],
        affiliates: [...tables.affiliates, { id: QA, company_entity_id: CO, program_id: PROG, display_name: 'Bo Applied', contact_email: 'bo@x.invalid', status: 'invited', terms_accepted_at: null, created_at: now, from_prospect_id: 'p-app' }],
        affiliate_notifications: [{ id: 'n-app', company_entity_id: CO, program_id: PROG, affiliate_id: QA, kind: 'signup_invite', to_email: 'bo@x.invalid', status: 'sent', created_at: '2026-11-25T21:40:00Z' },
          { id: 'n-out', company_entity_id: CO, program_id: PROG, affiliate_id: QO, kind: 'signup_invite', to_email: 'oz@x.invalid', status: 'sent', created_at: '2026-11-24T10:00:00Z' }] };
      apTables.affiliate_prospects.push({ id: 'p-out', company_entity_id: CO, program_id: PROG, display_name: 'Oz Reached', platform: 'youtube', handle: '@ozreached', contact_email: 'oz@x.invalid', source: 'serp', collected_at: now, evidence: {}, status: 'invited', affiliate_id: QO });
      apTables.affiliates.push({ id: QO, company_entity_id: CO, program_id: PROG, display_name: 'Oz Reached', contact_email: 'oz@x.invalid', status: 'invited', terms_accepted_at: null, created_at: now, from_prospect_id: 'p-out' });
      const ap = await suite.open('/v2/affiliates/index.html', apTables, { ready, rpc: { can_manage_affiliate_programs: true } });
      ap.on('pageerror', (e) => errors.push(e.message));
      await toAffiliates(ap);
      await ap.waitForFunction(() => (document.getElementById('affiliatesBody')?.textContent || '').includes('Bo Applied'), null, { timeout: 5000 });
      const row = await ap.$eval(`#affiliatesBody [data-act="aff-more"][data-id="${QA}"]`, (b) => b.closest('tr, article, .af-allprog, li')?.textContent.replace(/\s+/g, ' ') || '');
      R.has(row, 'approved', 'someone who applied and was approved reads approved, not invited');
      R.not(row, 'invited', 'and not invited');
      R.has(row, 'waiting on Bo to sign up', 'the card says whose turn it is');
      R.ok('there is no Resend on the card to press', !(await ap.$(`#affiliatesBody [data-act="invite-send"][data-id="p-app"]`)));
      await ap.click('#affiliatesBody [data-act="view-set"][data-v="list"]');
      await ap.waitForSelector('#affiliatesBody table.bcn-table', { timeout: 5000 });
      const lrow = await ap.$eval(`#affiliatesBody [data-act="aff-more"][data-id="${QA}"]`, (b) => b.closest('tr')?.textContent.replace(/\s+/g, ' ') || '');
      R.has(lrow, 'approved', 'the list reads approved too');
      R.has(lrow, 'via Sign-up · waiting on Bo · sent 2026-11-25', 'and how they came in and whose turn it is, in one short line');
      R.ok('with no button on the list row either', !(await ap.$(`#affiliatesBody [data-act="invite-send"][data-id="p-app"]`)));
      const orow = await ap.$eval(`#affiliatesBody [data-act="aff-more"][data-id="${QO}"]`, (b) => b.closest('tr')?.textContent.replace(/\s+/g, ' ') || '');
      R.has(orow, 'invited', 'someone we reached out to reads invited');
      R.has(orow, 'via Outreach · waiting on Oz · sent 2026-11-24', 'with how they came in');
      // The view is remembered for the next page; put tiles back.
      await ap.click('#affiliatesBody [data-act="view-set"][data-v="tiles"]');
      await ap.click(`#affiliatesBody [data-act="aff-more"][data-id="${QA}"]`);
      await ap.waitForSelector('#afDialogBody [data-act="invite-send"][data-id="p-app"]', { timeout: 5000 });
      R.has(await text(ap, '#afDialogBody'), 'Approved, link sent', 'and Resend is in the menu, under what happened');
      await closeDialog(ap);
      await ap.close();
    }

    const connected = [{ company_entity_id: CO, provider: 'paypal', environment: 'sandbox', is_active: true, account_email: 'brand@pay.invalid', payouts_enabled: true, credentials_set: true, last_tested_at: now, last_test_success: true, last_test_error: null, last_send_at: null }];

    const ppNoAddr = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected },
      { ready, rpc: ppRpc });
    ppNoAddr.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppNoAddr);
    await ppNoAddr.click('#tabs [data-tab="payouts"]');
    const noAddr = await text(ppNoAddr, '#payoutsBody');
    R.has(noAddr, 'brand@pay.invalid', 'a connected rail names the account it pays from');
    // The account line under the money band since 2026-12-03, in place of the
    // card that used to sit between two lists of payments.
    R.ok('under the PayPal mark, marked Sandbox', !!(await ppNoAddr.$('#payAcct img[alt="PayPal"]')) && (await text(ppNoAddr, '#payAcct')).includes('Sandbox'));
    R.ok('the flow ends in PayPal', !!(await ppNoAddr.$('#payoutsBody .af-flow-step:last-child img[alt="PayPal"]')));
    R.has(noAddr, 'No PayPal address from them yet', 'an affiliate who has not given an address cannot be paid');
    R.ok('and there is nothing to click', !(await ppNoAddr.$('#payoutsBody [data-act="pp-send"]')));
    await ppNoAddr.close();

    const ppReady = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }] },
      { ready, rpc: ppRpc });
    ppReady.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppReady);
    await ppReady.click('#tabs [data-tab="payouts"]');
    R.ok('an approved payout with an address can be sent', !!(await ppReady.$('#payoutsBody [data-act="pp-send"]')));
    // A sandbox connection pays nobody, and the page must not let anyone
    // believe otherwise: the card says so and the button says which it is.
    const readyText = await text(ppReady, '#payoutsBody');
    R.ok('a sandbox rail says it pays nobody', (await text(ppReady, '#payAcct')).includes('Sandbox') && readyText.includes('test payments only. Nobody is paid'));
    R.has(readyText, 'Test send (sandbox)', 'and the button says which kind of send it is');
    await ppReady.close();

    const ppLive = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout,
        affiliate_payout_connection_status_v: [{ ...connected[0], environment: 'live' }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }] },
      { ready, rpc: ppRpc });
    ppLive.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppLive);
    await ppLive.click('#tabs [data-tab="payouts"]');
    const liveText = await text(ppLive, '#payoutsBody');
    R.has(liveText, 'Send with PayPal', 'a live rail sends for real');
    R.ok('and says nothing about sandbox', !/Sandbox: test payments only/.test(liveText));
    await ppLive.close();

    // The bug the first sandbox run turned up: the payout was already paid and
    // the page still offered to send it. The claim refuses a second attempt, so
    // the button could only ever produce an error -- but it reads as "not paid".
    const ppPaid = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-paid', payout_id: PP, attempt: 1, state: 'paid', provider_status: 'SUCCESS', provider_item_id: 'i1', error_code: null, error_message: null, environment: 'sandbox', created_at: now }] },
      { ready, rpc: ppRpc });
    ppPaid.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppPaid);
    await ppPaid.click('#tabs [data-tab="payouts"]');
    const paidText = await text(ppPaid, '#payoutsBody');
    R.ok('a payout already paid is never offered another send',
      !(await ppPaid.$('#payoutsBody [data-act="pp-send"]')));
    R.ok('and it is not swept up by Send all either',
      !(await ppPaid.$('[data-act="pp-send-all"]')));
    R.has(paidText, 'PayPal (sandbox test): paid', 'the row says it is paid');
    await ppPaid.close();

    // Pay day is one button. It must send exactly what the rows would send one
    // at a time -- an affiliate who has given no PayPal address is skipped, not
    // attempted, because the attempt would be refused with their money owed.
    const AFF2 = '77777777-7777-4777-8777-777777777777';
    const PP2 = '88888888-8888-4888-8888-888888888888';
    const ppAll = await suite.open('/v2/affiliates/index.html',
      { ...tables,
        affiliate_programs: ppProgram,
        affiliates: [...tables.affiliates, { ...tables.affiliates[0], id: AFF2, display_name: 'Jo Hills', contact_email: 'jo@creator.invalid', from_prospect_id: null }],
        affiliate_payouts: [...ppPayout, { ...ppPayout[0], id: PP2, affiliate_id: AFF2 }],
        affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [] },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { state: 'paid' } } } });
    ppAll.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppAll);
    await ppAll.click('#tabs [data-tab="payouts"]');
    const allText = await text(ppAll, '#payoutsBody');
    R.has(allText, 'Test send 1 approved payout', 'Send all counts only the payouts it can actually send');
    await ppAll.click('[data-act="pp-send-all"]');
    await ppAll.click('[data-act="pp-send-all"]');   // the confirm
    await ppAll.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'send'), null, { timeout: 5000 }).catch(() => {});
    const sentAll = await ppAll.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'send').map((c) => c.body.payout_id));
    R.eq(sentAll, [PP], 'and sends only those, skipping the affiliate with no address');
    await ppAll.close();

    // The case the whole design is built around: an attempt that never
    // answered. PayPal may already have taken the money, so there is no second
    // Send -- and the check happens by itself rather than behind a button
    // somebody has to know to press.
    const ppFlight = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-1', payout_id: PP, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'sandbox', created_at: now }] },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 1, results: [{ state: 'sent' }] } } } });
    ppFlight.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppFlight);
    await ppFlight.click('#tabs [data-tab="payouts"]');
    const flight = await text(ppFlight, '#payoutsBody');
    R.ok('an attempt with no answer is never offered another Send', !(await ppFlight.$('#payoutsBody [data-act="pp-send"]')));
    R.has(flight, 'no answer yet', 'and the row says so in words');
    // The check is fired after the tab renders, so wait for it rather than
    // reading the call log on the same tick -- a slower runner had not got
    // there yet, which is what made this red on main.
    await ppFlight.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'refresh'), null, { timeout: 5000 }).catch(() => {});
    const auto = await ppFlight.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh'));
    R.ok('and the open attempt is checked without being asked', auto.length === 1);
    R.ok('that automatic check never asks PayPal to send', auto[0]?.body?.retry !== true);
    R.ok('a finance person gets Retry send for an attempt PayPal never confirmed', !!(await ppFlight.$('#payoutsBody [data-act="pp-retry"]')));
    await ppFlight.click('#payoutsBody [data-act="pp-retry"]');
    await ppFlight.click('#payoutsBody [data-act="pp-retry"]');
    await ppFlight.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.body?.retry === true), null, { timeout: 5000 }).catch(() => {});
    const retry = await ppFlight.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.retry === true).map((c) => c.body));
    R.ok('Retry names that one payout', retry.length === 1 && retry[0].action === 'refresh' && retry[0].payout_id === '' + PP + '');
    await ppFlight.close();

    // Friday auto-pay, as Money REPORTS it. The automation is only
    // trustworthy if a person can see what it did, including the weeks it
    // decided to do nothing -- and the payments that need chasing come above
    // the next payout to build, because money nobody is watching outranks
    // work waiting to be done.
    const autoProg = [{ ...ppProgram[0], payout_mode: 'auto_friday', auto_pay_ceiling_cents: 100000 }];
    const ppAuto = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: autoProg, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-ret', payout_id: PP, attempt: 1, state: 'returned', provider_status: 'RETURNED', provider_item_id: 'i9', error_code: null, error_message: 'Receiver cannot receive funds', environment: 'live', created_at: now, sent_at: now, settled_at: now, fee_cents: 25 }],
        affiliate_autopay_runs: [{ id: 'run-1', company_entity_id: CO, program_id: ppProgram[0].id, ran_for_date: '2026-11-27', considered: 4, built: 2, approved: 1, over_ceiling: 1, nothing_payable: 2, below_minimum: 0, errored: 0, approved_cents: 4411, currency: 'USD', finished_at: now }] },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 0, results: [] } } } });
    ppAuto.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppAuto);
    await ppAuto.click('#tabs [data-tab="payouts"]');
    const autoBody = await text(ppAuto, '#payoutsBody');
    R.has(autoBody, 'Paying on its own', 'Money shows what the Friday run is doing');
    R.has(autoBody, 'Friday 2026-11-27', 'named by the Friday it ran for, not the day it happened to run');
    R.has(autoBody, '$44.11 to 1 affiliate', 'what it released');
    R.has(autoBody, '1 over the limit, waiting for you', 'and what it left for a person');
    R.has(autoBody, 'Up to $1,000.00 goes out without you', 'with the ceiling said plainly');
    R.has(autoBody, 'Payments to look at', 'money that came back is surfaced, not buried in a row');
    R.has(autoBody, 'Came back', 'in the words a person needs');
    R.has(autoBody, 'Receiver cannot receive funds', "and PayPal's own reason, unparaphrased");
    // Order matters: a payment nobody is chasing comes before the list of
    // everything owed and paid.
    R.ok('payments to look at come above the payout list', await ppAuto.evaluate(() => {
      const heads = [...document.querySelectorAll('#payoutsBody .af-surface h2')].map((h) => h.textContent.trim());
      return heads.includes('Payments to look at') && heads.indexOf('Payments to look at') < heads.indexOf('Payouts');
    }));
    await ppAuto.close();

    // A quiet Friday is a RECORDED outcome, never a silence: "nobody was owed
    // anything" and "the schedule is broken" must not look the same.
    const ppQuiet = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: autoProg, affiliate_payouts: [], affiliate_payout_connection_status_v: connected,
        affiliate_payout_sends: [],
        affiliate_autopay_runs: [{ id: 'run-2', company_entity_id: CO, program_id: ppProgram[0].id, ran_for_date: '2026-11-27', considered: 3, built: 0, approved: 0, over_ceiling: 0, nothing_payable: 3, below_minimum: 0, errored: 0, approved_cents: 0, currency: 'USD', finished_at: now }] },
      { ready, rpc: ppRpc });
    ppQuiet.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppQuiet);
    await ppQuiet.click('#tabs [data-tab="payouts"]');
    const quiet = await text(ppQuiet, '#payoutsBody');
    R.has(quiet, 'nobody was owed anything past the refund hold', 'a Friday that paid nobody still says what it decided');
    R.not(quiet, 'Payments to look at', 'and nothing is flagged when nothing needs chasing');
    await ppQuiet.close();

    // ...once, however many times the tab re-renders: each check is a call to
    // PayPal, and a render loop would be a call loop.
    const ppTwice = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-1', payout_id: PP, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'sandbox', created_at: now }] },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 1, results: [{ state: 'sent' }] } } } });
    ppTwice.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppTwice);
    await ppTwice.click('#tabs [data-tab="payouts"]');
    await closeDialog(ppTwice);
    await openPlace(ppTwice, 'overview');
    await closeDialog(ppTwice);
    await ppTwice.click('#tabs [data-tab="payouts"]');
    // Give a second check every chance to land before counting it.
    await ppTwice.waitForFunction(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh').length > 1, null, { timeout: 1500 }).catch(() => {});
    const twice = await ppTwice.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh'));
    R.ok('the automatic check does not repeat on every render', twice.length === 1);
    await ppTwice.close();

    // The endpoint's untargeted refresh reads only the OLDEST 50 open attempts
    // across the company, so the page must ask for each payout by id: a newer
    // attempt behind 50 long-unclaimed items is otherwise never checked
    // (review cycle 1). Fifty old unclaimed, one new `unknown`, plus one open
    // SANDBOX attempt that the live account must leave alone.
    const old50 = Array.from({ length: 50 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const NEWEST = 'bbbbbbbb-0000-4000-8000-000000000051';
    const SBX = 'cccccccc-0000-4000-8000-000000000052';
    // An `unknown` whose attempt id sorts BELOW every unclaimed one ('!' is
    // before any digit): the worklist is read in id-descending pages, so
    // without the priority sort it would be checked last, after fifty
    // attempts that block nothing new.
    const OLDUNK = '10000000-0000-4000-8000-000000000053';
    const manyPayouts = [...old50, NEWEST, SBX, OLDUNK].map((id) => ({ ...ppPayout[0], id }));
    const manySends = [
      ...old50.map((id, i) => ({ id: `s-${i}`, payout_id: id, attempt: 1, state: 'unclaimed', provider_status: 'UNCLAIMED', provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: '2026-10-01T00:00:00Z' })),
      { id: 's-new', payout_id: NEWEST, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: now },
      { id: 's-sbx', payout_id: SBX, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'sandbox', created_at: now },
      { id: 's-!oldunk', payout_id: OLDUNK, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: '2026-09-15T00:00:00Z' },
    ];
    const ppMany = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: manyPayouts,
        affiliate_payout_connection_status_v: [{ ...connected[0], environment: 'live' }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: manySends },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 1, results: [{ state: 'unclaimed' }] } } } });
    ppMany.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppMany);
    await ppMany.click('#tabs [data-tab="payouts"]');
    const refreshes = () => ppMany.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh').map((c) => c.body.payout_id || null));
    await ppMany.waitForFunction(() => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh').length >= 52, null, { timeout: 15000 }).catch(() => {});
    const auto51 = await refreshes();
    R.ok('every automatic check names its payout', auto51.length > 0 && auto51.every(Boolean));
    R.ok('the newest open attempt is checked even behind fifty older ones', auto51.includes(NEWEST));
    R.ok('and the ones with no answer are checked before the unclaimed ones, however old',
      auto51.indexOf(OLDUNK) !== -1 && auto51.indexOf(OLDUNK) < auto51.indexOf(old50[0]));
    R.ok('an attempt on the other account is not checked against this one', !auto51.includes(SBX));
    await ppMany.close();

    // The page's history is the newest 200 attempts of ANY state. An older
    // attempt still open behind 200 paid ones is not in it, so the worklist
    // must come from its own query -- automatic and manual both (cycle 2).
    const OLDOPEN = 'dddddddd-0000-4000-8000-000000000001';
    const paid200 = Array.from({ length: 200 }, (_, i) => `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const ppDeep = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram,
        affiliate_payouts: [OLDOPEN, ...paid200].map((id) => ({ ...ppPayout[0], id })),
        affiliate_payout_connection_status_v: [{ ...connected[0], environment: 'live' }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        // Listed last, so the harness's limit(200) leaves it out of the history
        // exactly as the real newest-first query would.
        affiliate_payout_sends: [
          ...paid200.map((id, i) => ({ id: `p-${i}`, company_entity_id: CO, payout_id: id, attempt: 1, state: 'paid', provider_status: 'SUCCESS', provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: `2026-11-${String(1 + (i % 12)).padStart(2, '0')}T00:00:${String(i % 60).padStart(2, '0')}Z` })),
          { id: 's-old', company_entity_id: CO, payout_id: OLDOPEN, attempt: 1, state: 'sent', provider_status: 'PENDING', provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: '2026-09-01T00:00:00Z' },
        ] },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 1, results: [{ state: 'sent' }] } } } });
    ppDeep.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppDeep);
    await ppDeep.click('#tabs [data-tab="payouts"]');
    const deepCalls = () => ppDeep.evaluate((id) => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.action === 'refresh' && c.body.payout_id === id).length, OLDOPEN);
    await ppDeep.waitForFunction((id) => (window.__EDGE_CALLS__ || []).some((c) => c.body?.payout_id === id), OLDOPEN, { timeout: 5000 }).catch(() => {});
    R.ok('an open attempt behind 200 newer paid ones is still checked automatically', (await deepCalls()) === 1);
    // Check payment status is one of the payout account's controls, behind
    // Money's one ··· (Blake 2026-12-03).
    await ppDeep.click('#payoutsBody [data-act="money-more"]');
    await ppDeep.waitForSelector('#afDialogBody [data-act="pp-refresh"]', { timeout: 5000 });
    await ppDeep.click('#afDialogBody [data-act="pp-refresh"]');
    await ppDeep.waitForFunction((id) => (window.__EDGE_CALLS__ || []).filter((c) => c.body?.payout_id === id).length > 1, OLDOPEN, { timeout: 5000 }).catch(() => {});
    R.ok('and by Check payment status', (await deepCalls()) === 2);
    await ppDeep.close();

    // Past one page, while the set moves. 1,001 open attempts; between the
    // first and second page reads, one first-page row settles (another tab, or
    // the reconcile straight after a send). An offset would then skip the
    // lowest row; the keyset must still reach it.
    const openIds = Array.from({ length: 1001 }, (_, i) => `99999999-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const LOWEST = openIds[0];          // smallest id: last in id-descending order
    const FLIPS = openIds[500];         // on the first page
    const ppPaged = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout,
        affiliate_payout_connection_status_v: [{ ...connected[0], environment: 'live' }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: openIds.map((id) => ({ id, company_entity_id: CO, payout_id: id, attempt: 1, state: 'sent', provider_status: 'PENDING', provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: '2026-10-01T00:00:00Z' })) },
      { ready, rpc: ppRpc, edge: { 'affiliate-payouts': { status: 200, body: { checked: 1, results: [{ state: 'sent' }] } } } });
    ppPaged.on('pageerror', (e) => errors.push(e.message));
    await ppPaged.evaluate((flip) => {
      // The second read of the open set is when the row settles.
      let reads = 0;
      const push = window.__QUERIES__.push.bind(window.__QUERIES__);
      window.__QUERIES__.push = (q) => {
        if (q.table === 'affiliate_payout_sends' && /payout_id, state, environment/.test(q.columns || '') && ++reads === 2) {
          window.__FIXTURE_TABLES__.affiliate_payout_sends.find((r) => r.id === flip).state = 'paid';
        }
        return push(q);
      };
    }, FLIPS);
    await closeDialog(ppPaged);
    await ppPaged.click('#tabs [data-tab="payouts"]');
    await ppPaged.waitForFunction((id) => (window.__EDGE_CALLS__ || []).some((c) => c.body?.payout_id === id), LOWEST, { timeout: 20000 }).catch(() => {});
    R.ok('an open attempt past the first page is checked even when the set moves between pages',
      await ppPaged.evaluate((id) => (window.__EDGE_CALLS__ || []).some((c) => c.body?.action === 'refresh' && c.body.payout_id === id), LOWEST));
    await ppPaged.close();

    // A sandbox test settles nothing, so it does not stand in the way of the
    // real payment either -- and the database would allow that payment, so a
    // page that hides it strands the payout (review cycle 2, finding 3).
    const ppAfterTest = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout,
        affiliate_payout_connection_status_v: [{ ...connected[0], environment: 'live' }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-sbx', payout_id: PP, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'sandbox', created_at: now }] },
      { ready, rpc: ppRpc });
    ppAfterTest.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppAfterTest);
    await ppAfterTest.click('#tabs [data-tab="payouts"]');
    const afterTest = await text(ppAfterTest, '#payoutsBody');
    R.ok('an open SANDBOX attempt does not block the live payment',
      !!(await ppAfterTest.$('#payoutsBody [data-act="pp-send"]')));
    R.has(afterTest, 'Send with PayPal', 'and it is offered as the real send');
    R.ok('the sandbox attempt is not offered for checking against the live account',
      !(await ppAfterTest.$('#payoutsBody [data-act="pp-refresh"][data-id]')));
    await ppAfterTest.close();

    // The mirror of it: a LIVE attempt in flight blocks everything, and when
    // the sandbox app is the one connected it cannot be checked either, so the
    // page says which account to reconnect.
    const ppLiveFlight = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [{ id: 'send-live', payout_id: PP, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null, error_code: null, error_message: null, environment: 'live', created_at: now }] },
      { ready, rpc: ppRpc });
    ppLiveFlight.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppLiveFlight);
    await ppLiveFlight.click('#tabs [data-tab="payouts"]');
    const liveFlight = await text(ppLiveFlight, '#payoutsBody');
    R.ok('a live attempt in flight blocks the sandbox send',
      !(await ppLiveFlight.$('#payoutsBody [data-act="pp-send"]')));
    R.has(liveFlight, 'Reconnect the live PayPal account', 'and says which account can check it');
    await ppLiveFlight.close();

    // A send that fell over mid-call. The attempt is on file as `unknown`, so
    // the page must re-read after the failure: the row that still offers Send
    // is an invitation to pay twice.
    const ppFail = await suite.open('/v2/affiliates/index.html',
      { ...tables, affiliate_programs: ppProgram, affiliate_payouts: ppPayout, affiliate_payout_connection_status_v: connected,
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: AFF, provider: 'paypal', payout_email: 'pat@pay.invalid' }],
        affiliate_payout_sends: [] },
      { ready,
        rpc: ppRpc,
        edge: { 'affiliate-payouts': { status: 502, body: { state: 'unknown', error: 'PayPal did not answer (socket hang up). The payment may have gone through — use Check status before trying again.' } } } });
    ppFail.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ppFail);
    await ppFail.click('#tabs [data-tab="payouts"]');
    // What the failed call left behind at the database.
    await ppFail.evaluate((row) => { window.__FIXTURE_TABLES__.affiliate_payout_sends = [row]; }, {
      id: 'send-f', payout_id: PP, attempt: 1, state: 'unknown', provider_status: null, provider_item_id: null,
      error_code: null, error_message: null, environment: 'sandbox', created_at: now,
    });
    await ppFail.click('#payoutsBody [data-act="pp-send"]');
    await ppFail.click('#payoutsBody [data-act="pp-send"]');   // the confirm
    await ppFail.waitForFunction(() => !document.querySelector('#payoutsBody [data-act="pp-send"]'), null, { timeout: 5000 }).catch(() => {});
    R.has(await text(ppFail, '#status'), 'may have gone through', 'the person is told the money may have moved');
    R.ok('and the row stops offering Send', !(await ppFail.$('#payoutsBody [data-act="pp-send"]')));
    R.ok('offering Check status instead', !!(await ppFail.$('#payoutsBody [data-act="pp-refresh"]')));
    R.ok('and it was sent to PayPal exactly once',
      (await ppFail.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.body?.action === 'send').length)) === 1);
    await ppFail.close();

    ran.push(4); }
    // ── Home: one press per queue row, and what runs on its own ───────────
    // Blake, 2026-11-13: "I shouldn't have to press so many buttons to move
    // along the flow." Each row that can be finished from Home carries the
    // press that finishes it, over every row it names.
    const AFF_Q = '33333333-3333-4333-8333-333333333333';
    const qTables = { ...tables,
      affiliate_programs: [{ ...tables.affiliate_programs[0], default_discount_percent: 15, auto_share_launches: true }],
      affiliates: [...tables.affiliates, { id: AFF_Q, company_entity_id: CO, program_id: PROG, display_name: 'Pat Trails', status: 'active', created_at: now }],
      affiliate_outreach_drafts: [
        { id: 'd1', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'draft', subject: 'Hi', body: 'x', created_at: now },
        { id: 'd2', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'draft', subject: 'Hi', body: 'y', created_at: now },
        { id: 'd3', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'sent', subject: 'Hi', body: 'z', created_at: now }],
      affiliate_balances_v: [...tables.affiliate_balances_v,
        { company_entity_id: CO, program_id: PROG, affiliate_id: AFF_Q, currency: 'USD', earned_cents: 900, refund_adjustment_cents: null, claimed_cents: 0, paid_cents: 0, unclaimed_cents: 900 },
        { company_entity_id: CO, program_id: PROG, affiliate_id: 'other-cur', currency: 'CAD', earned_cents: 900, refund_adjustment_cents: null, claimed_cents: 0, paid_cents: 0, unclaimed_cents: 900 }] };
    if (part === 5) {
    const home = await suite.open('/v2/affiliates/index.html', qTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    home.on('pageerror', (e) => errors.push(e.message));
    await toProgram(home);
    if (process.env.PROGRAM_SHOT) { await home.setViewportSize({ width: 1280, height: 1200 }); await (await home.$('#overviewBody')).screenshot({ path: process.env.PROGRAM_SHOT }); }
    const hv = await text(home, '#overviewBody');
    R.not(hv, 'Approve all', 'nothing asks for a second approval: reaching out already gave it');
    R.has(hv, '2 messages written but not queued to send', 'a draft the database refused to queue is named, because that one does need a person');
    R.has(hv, 'Make 1 code', 'the codeless affiliate gets a code with one press');
    R.has(hv, 'Build 2 payouts', 'every affiliate owed in the program currency gets a payout with one press');
    R.has(hv, 'Share every launch', 'launch sharing is shown as running');
    R.has(hv, 'Code for each new affiliate · 15% off', 'automatic codes are shown with what they give');
    R.not(hv, 'Pay every Friday', 'no auto-pay switch before its columns exist');
    const lastWrite = (table, op) => home.evaluate(([t, o]) => window.__QUERIES__.filter((q) => q.table === t && q._op === o).pop() || null, [table, op]);
    await home.click('#overviewBody [data-act="q-codes"]');
    await home.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_codes' && q._op === 'insert'), null, { timeout: 5000 });
    const cq = await lastWrite('affiliate_codes', 'insert');
    const cRows = Array.isArray(cq.rows) ? cq.rows : [cq.rows];
    R.eq(cRows.map((r) => r.affiliate_id), [AFF_Q], 'a code is made only for the affiliate without one');
    R.eq(cRows[0].status, 'pending', 'it waits for the AI to create it in Shopify');
    R.eq(Number(cRows[0].discount_percent), 15, 'at the program\'s own discount');
    R.eq(cRows[0].code, 'PATTRAILS15', 'named from the affiliate');
    await home.click('#overviewBody [data-act="q-payouts"]');
    await home.waitForFunction(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_build_payout').length >= 2, null, { timeout: 5000 });
    const built = await home.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_build_payout').map((q) => q.args.p_affiliate));
    R.eq(built.sort(), [AFF, AFF_Q].sort(), 'a payout is built for each affiliate owed in the program currency, and no other');
    R.ok('and nothing is approved or sent by that press', !(await home.evaluate(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_approve_payout'))));
    await home.click('#overviewBody [data-act="auto-share"]');
    await home.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 });
    R.eq((await lastWrite('affiliate_programs', 'update')).patch.auto_share_launches, false, 'the launch switch turns sharing off');
    await home.close();

    // Friday auto-pay arrives with the payouts work: shown once its columns
    // exist, and a live switch only for someone who may approve payouts.
    // The switch is on Setup's Pay card, with the rest of how this program
    // pays. It used to be only on the Program tab, whose card is not drawn at
    // all in the company view, so a workspace with more than one program could
    // not reach it (Blake 2026-12-03: "i dont see toggle").
    const autoPayTables = { ...qTables, affiliate_programs: [{ ...qTables.affiliate_programs[0], payout_method: 'paypal_payouts', payout_mode: 'approve_each', auto_pay_ceiling_cents: 100000 }] };
    const toSetup = async (pg) => { await pg.click('#tabs [data-tab="program"]'); await pg.waitForSelector('#rowAutoPay', { timeout: 5000 }); };
    const payMoney = await suite.open('/v2/affiliates/index.html', autoPayTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    payMoney.on('pageerror', (e) => errors.push(e.message));
    await toSetup(payMoney);
    R.has(await text(payMoney, '#rowAutoPay'), 'up to $1,000.00 each', 'auto-pay shows its ceiling in the program currency');
    await payMoney.click('#rowAutoPay [data-act="auto-pay"]');
    await payMoney.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 });
    R.eq(await payMoney.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch.payout_mode), 'auto_friday', 'the switch turns Friday pay on');
    await toProgram(payMoney);
    R.ok('and the Program tab reads it rather than offering a second switch',
      (await text(payMoney, '#overviewBody')).includes('Pay every Friday') && !(await payMoney.$('#overviewBody [data-act="auto-pay"]')));
    await payMoney.close();
    const payNoMoney = await suite.open('/v2/affiliates/index.html', autoPayTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: false } });
    payNoMoney.on('pageerror', (e) => errors.push(e.message));
    await toSetup(payNoMoney);
    R.ok('someone who cannot approve payouts cannot turn on auto-pay', await payNoMoney.evaluate(() => document.querySelector('#rowAutoPay [data-act="auto-pay"]')?.disabled === true));
    await payNoMoney.close();
    // A program paying by hand shows the switch it cannot move, and why,
    // rather than hiding it.
    const payByHand = await suite.open('/v2/affiliates/index.html',
      { ...qTables, affiliate_programs: [{ ...qTables.affiliate_programs[0], payout_method: 'manual', payout_mode: 'approve_each', auto_pay_ceiling_cents: 100000 }] },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    payByHand.on('pageerror', (e) => errors.push(e.message));
    await toSetup(payByHand);
    R.ok('a program paying by hand says what to change first', (await text(payByHand, '#rowAutoPay')).includes('set Pay affiliates to PayPal first')
      && await payByHand.evaluate(() => document.querySelector('#rowAutoPay [data-act="auto-pay"]')?.disabled === true));
    await payByHand.close();

    // Pay on links (20261204040000). Shown once the program rows carry the
    // column, so a workspace whose database is behind sees nothing; the
    // switch, the window and the two-rep rule save together.
    const linkTables = { ...qTables,
      affiliate_programs: [{ ...qTables.affiliate_programs[0], credit_link_visits: false, link_credit_window_days: 30, link_credit_tie: 'last_touch' }],
      affiliate_attributions: [...qTables.affiliate_attributions,
        { id: 'aL', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: '1601', order_number: '#1601', order_day: DAY_A1, order_currency: 'USD',
          codes_on_order: 0, matched_code: null, basis: 'affiliate_link_visit', credit_source: 'link_visit', matched_utm_campaign: 'pat10',
          link_visit_id: 'gid://shopify/CustomerVisit/55', link_visit_at: now, gross_subtotal_cents: 4000, refunded_subtotal_cents: 0, commissionable_cents: 4000 }] };
    const linkBehind = await suite.open('/v2/affiliates/index.html', qTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    linkBehind.on('pageerror', (e) => errors.push(e.message));
    await linkBehind.click('#tabs [data-tab="program"]');
    await linkBehind.waitForFunction(() => !!document.getElementById('pGrace'), null, { timeout: 5000 });
    R.ok('pay on links is not offered before the program rows carry it', !(await linkBehind.$('#pLinkCredit')));
    await linkBehind.close();
    const link = await suite.open('/v2/affiliates/index.html', linkTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    link.on('pageerror', (e) => errors.push(e.message));
    await link.click('#tabs [data-tab="program"]');
    await link.waitForFunction(() => !!document.getElementById('pLinkCredit'), null, { timeout: 5000 });
    R.eq(await link.evaluate(() => document.getElementById('pLinkCredit').value), 'no', 'pay on links starts off');
    await link.click('#programBody [data-seg="pLinkCredit"][data-v="yes"]');
    await link.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.credit_link_visits === true), null, { timeout: 5000 });
    const lp = await link.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch);
    R.eq([lp.credit_link_visits, lp.link_credit_window_days, lp.link_credit_tie], [true, 30, 'last_touch'], 'Setup saves the switch, the window and the tie rule');
    await link.click('#programBody [data-seg="pLinkTie"][data-v="refuse"]');
    await link.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.link_credit_tie === 'refuse'), null, { timeout: 5000 });
    R.ok('two reps on one order can be set to credit neither',
      await link.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.link_credit_tie === 'refuse')));
    // Records says WHY the order earned, and what the proof is, because an
    // order with no code on it is the one a person will question.
    await openRecords(link);
    await recTab(link, 'orders');
    await link.waitForFunction(() => /#1601/.test(document.getElementById('recordsBody')?.textContent || ''), null, { timeout: 5000 });
    const rtext = await text(link, '#recordsBody');
    R.has(rtext, 'Earns: credited by link', 'Records names a link-credited order as one that earns');
    R.has(rtext, 'pat10', 'and shows the campaign that named the rep, where a code would be');
    await link.close();

    // ── Payout blocks (20261213060000) ────────────────────────────────────
    // Sources whose orders never pay a rep and never count as revenue. Rules
    // ship OFF, so the page's job is to show what each one has held, to make
    // switching one on one press, and never to read money already paid out as
    // "not paid".
    const BRULE = 'bbbbbbbb-1111-4111-8111-000000000001';
    const blockTables = { ...qTables,
      affiliate_payout_blocks: [
        { id: BRULE, company_entity_id: CO, program_id: null, kind: 'channel', pattern: 'Shop App', label: 'Shop App', match_mode: 'exact', touch: 'last', effective_from: '2026-12-01', active: true, created_at: now },
        { id: 'bbbbbbbb-1111-4111-8111-000000000002', company_entity_id: CO, program_id: null, kind: 'referrer_host', pattern: 'capitaloneshopping.com', label: 'Capital One Shopping', match_mode: 'suffix', touch: 'last', effective_from: null, active: false, created_at: now }],
      affiliate_payout_block_effect_v: [
        { company_entity_id: CO, rule_id: BRULE, orders_held: 3, orders_paid_before_rule: 1, affiliates: 1, revenue_not_credited_cents: 30000, commission_reversed_cents: 3000, first_order_day: DAY_A2, last_order_day: DAY_A1 }],
      affiliate_payout_block_candidates_v: [
        { company_entity_id: CO, program_id: PROG, kind: 'referrer_host', value: 'simplycodes.com', orders: 4, orders_blocked: 0, base_cents: 24000, first_order_day: DAY_A2, last_order_day: DAY_A1, blocked: false },
        { company_entity_id: CO, program_id: PROG, kind: 'channel', value: 'shop app', orders: 3, orders_blocked: 3, base_cents: 0, first_order_day: DAY_A2, last_order_day: DAY_A1, blocked: true }],
      affiliate_payout_block_dismissals: [
        { id: 'dis1', company_entity_id: CO, kind: 'referrer_host', pattern: 'auth.govx.com', note: null, created_at: now }],
      silo_coupon_source_catalog: [
        { slug: 'honey', label: 'Honey', kind: 'referrer_host', pattern: 'joinhoney.com', match_mode: 'suffix', note: null, active: true },
        { slug: 'rakuten', label: 'Rakuten', kind: 'referrer_host', pattern: 'rakuten.com', match_mode: 'suffix', note: null, active: true }],
      affiliate_attributions: [...qTables.affiliate_attributions,
        { id: 'aB', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: '1701', order_number: '#1701', order_day: DAY_A1, order_currency: 'USD',
          codes_on_order: 1, matched_code: 'PAT10', basis: 'blocked_source', blocked_rule_id: BRULE, blocked_value: 'shop app', blocked_prior_basis: 'single_affiliate_code',
          gross_subtotal_cents: 9600, refunded_subtotal_cents: 0, commissionable_cents: 0 },
        { id: 'aP', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, order_id: '1702', order_number: '#1702', order_day: DAY_A1, order_currency: 'USD',
          codes_on_order: 1, matched_code: 'PAT10', basis: 'single_affiliate_code', blocked_rule_id: BRULE, blocked_value: 'shop app',
          gross_subtotal_cents: 6200, refunded_subtotal_cents: 0, commissionable_cents: 6200 }] };

    // Setup, waiting on a row every program has -- these fixtures carry no
    // auto-pay columns, so #rowAutoPay is not the thing to wait for.
    const toBlocks = async (pg) => { await pg.click('#tabs [data-tab="program"]'); await pg.waitForSelector('#pGrace', { timeout: 5000 }); };
    // A workspace whose database is behind sees no card at all, and no
    // complaint: the rules simply do not exist yet.
    const blkBehind = await suite.open('/v2/affiliates/index.html', blockTables,
      { ready, broken: ['affiliate_payout_blocks'], rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    blkBehind.on('pageerror', (e) => errors.push(e.message));
    await toBlocks(blkBehind);
    const behindText = await text(blkBehind, '#programBody');
    R.not(behindText, 'Payout blocks', 'no payout blocks card before the migration');
    R.not(behindText, 'could not be read', 'and the rest of Setup is not disturbed by it');
    await blkBehind.close();
    // Every rule off: Apply says so instead of "applied", and runs nothing
    // (Blake 2026-12-15 pressed Apply on 37 rules that were all off).
    const blkOff = await suite.open('/v2/affiliates/index.html', { ...blockTables, affiliate_payout_blocks: blockTables.affiliate_payout_blocks.map((r) => ({ ...r, active: false })) },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
        affiliate_apply_payout_blocks: () => ({ orders_blocked: 0, orders_released: 1 }), affiliate_accrue_commissions: () => ({ entries_reduced: 0 }) } });
    blkOff.on('pageerror', (e) => errors.push(e.message));
    await toBlocks(blkOff);
    await blkOff.waitForSelector('#programBody [data-act="block-apply"]', { timeout: 5000 });
    R.ok('a rule that is off reads Off, and its button says Turn on', await blkOff.evaluate(() => {
      const b = document.querySelector('#programBody [data-act="block-toggle"]');
      return !!b && b.textContent.trim() === 'Turn on' && /Off/.test(b.closest('.af-rowacts')?.textContent || '');
    }));
    await blkOff.click('#programBody [data-act="block-apply"]');
    await blkOff.waitForFunction(() => /No rule is on/.test(document.body.textContent), null, { timeout: 5000 }).catch(() => {});
    // It still runs the pass: that is what releases orders an earlier rule
    // held, and the retry after a switch-off whose pass failed (review #1730).
    await blkOff.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_accrue_commissions'), null, { timeout: 5000 }).catch(() => {});
    R.ok('Apply with every rule off says no rule is on, and still runs the pass that releases held orders', await blkOff.evaluate(() => /No rule is on/.test(document.body.textContent)
      && window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_apply_payout_blocks') && window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_accrue_commissions')));
    await blkOff.close();
    // The same retry when the pass fails: a red line and Apply again, never
    // "nothing is held" (review of #1730, cycle 2).
    const blkFail = await suite.open('/v2/affiliates/index.html', { ...blockTables, affiliate_payout_blocks: blockTables.affiliate_payout_blocks.map((r) => ({ ...r, active: false })) },
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
        affiliate_apply_payout_blocks: () => ({ __error: { message: 'boom', code: 'P0001' } }), affiliate_accrue_commissions: () => ({ entries_reduced: 0 }) } });
    blkFail.on('pageerror', (e) => errors.push(e.message));
    await toBlocks(blkFail);
    await blkFail.waitForSelector('#programBody [data-act="block-apply"]', { timeout: 5000 });
    await blkFail.click('#programBody [data-act="block-apply"]');
    await blkFail.waitForFunction(() => /could not be applied/.test(document.body.textContent), null, { timeout: 5000 }).catch(() => {});
    R.ok('a failed pass says it could not be applied, in red, and never that nothing is held', await blkFail.evaluate(() => {
      const st = document.getElementById('status');
      return /could not be applied/.test(st?.textContent || '') && /neg/.test(st?.className || '') && !/nothing is held/.test(document.body.textContent);
    }));
    await blkFail.close();

    const blk = await suite.open('/v2/affiliates/index.html', blockTables,
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true, // RPC fixtures cross into the page as SOURCE, so a plain object becomes
        // "[object Object]" and the page throws: a function is the shape here.
        affiliate_apply_payout_blocks: () => ({ orders_blocked: 2, orders_released: 0 }),
        affiliate_accrue_commissions: () => ({ entries_reduced: 2 }),
        affiliate_payout_block_suggestions: () => ([
          { kind: 'channel', value: 'Shop Appz', confidence: 'likely', orders: 100, orders_with_code: 60, orders_with_affiliate_code: 40,
            no_journey_orders: 100, code_rate: 0.6, affiliate_code_rate: 0.4, code_lift: 3.8, affiliate_code_lift: 12.2,
            first_touch_share: null, late_last_share: null, store_code_rate: 0.156, store_affiliate_code_rate: 0.0328,
            share_of_store_orders: 0.078, first_day: '2026-11-15', last_day: '2026-12-13', on_silo_list: false,
            reasons: ['affiliate_code_lift', 'discount_code_lift'] },
          { kind: 'referrer_host', value: 'movarodeal.com', confidence: 'possible', orders: 26, orders_with_code: 12, orders_with_affiliate_code: 0,
            no_journey_orders: 0, code_rate: 0.46, affiliate_code_rate: 0, code_lift: 2.9, affiliate_code_lift: null,
            first_touch_share: 0, late_last_share: 0.44, store_code_rate: 0.156, store_affiliate_code_rate: 0.0328,
            share_of_store_orders: 0.02, first_day: '2026-11-20', last_day: '2026-12-13', on_silo_list: false,
            reasons: ['journey_position'] }]) } });
    blk.on('pageerror', (e) => errors.push(e.message));
    await toBlocks(blk);
    await blk.waitForFunction(() => /Payout blocks/.test(document.getElementById('programBody')?.textContent || ''), null, { timeout: 5000 });
    const btext = await text(blk, '#programBody');
    R.has(btext, 'Shop App', 'the rule is named the way a person wrote it, not by a channel id');
    R.has(btext, 'Commission not paid', 'what the rules have held back is on the card');
    R.has(btext, '$30.00', 'the commission a rule took back is the measured number');
    R.has(btext, 'simplycodes.com', 'a source the journeys show, with no rule yet, is offered');
    R.not(btext, 'shop app', 'a source a rule already covers is not offered again');
    // One press switches a rule on, and the money moves with it: the same
    // pass the nightly run calls, then the accrual that appends the reversal.
    await blk.click('#programBody [data-act="block-toggle"][data-id="bbbbbbbb-1111-4111-8111-000000000002"]');
    await blk.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_payout_blocks' && q._op === 'update' && q.patch?.active === true), null, { timeout: 5000 });
    await blk.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_apply_payout_blocks'), null, { timeout: 5000 });
    R.ok('switching a rule on applies it and accrues, so the ledger agrees with the screen',
      await blk.evaluate(() => {
        const names = window.__QUERIES__.filter((q) => q._op === 'rpc').map((q) => q.table);
        return names.includes('rpc:affiliate_apply_payout_blocks') && names.includes('rpc:affiliate_accrue_commissions')
          && names.indexOf('rpc:affiliate_apply_payout_blocks') < names.lastIndexOf('rpc:affiliate_accrue_commissions');
      }));
    // SILO's starter list is copied in OFF: a person decides which matter.
    await blk.click('#programBody [data-act="block-seed"]');
    await blk.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_payout_blocks' && q._op === 'insert'), null, { timeout: 5000 });
    const seeded = await blk.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_payout_blocks' && q._op === 'insert').pop().rows);
    R.ok('every source copied from SILO\u2019s list arrives switched off',
      Array.isArray(seeded) && seeded.length === 2 && seeded.every((r) => r.active === false));

    // ── Suggested (20261214080000) ────────────────────────────────────────
    // What SILO thinks may be leaking, from the whole store's traffic. Each
    // row has to carry the measured reason it is there, because the press
    // beside it writes a rule.
    R.has(btext, 'Suggested', 'the panel says how many sources SILO would write a rule for');
    R.has(btext, 'movarodeal.com', 'a site that only ever arrives last is suggested');
    R.has(btext, 'Likely', 'two signals read as likely');
    R.has(btext, 'Possible', 'and one reads as possible');
    R.has(btext, '40 orders on an affiliate code', 'the affiliate-code evidence is the measured count');
    R.has(btext, '3% store-wide', 'against this brand\u2019s own baseline, not a threshold');
    R.has(btext, 'arrives last on 44% of its visits', 'the journey position is said in full');
    R.has(btext, 'auth.govx.com', 'what a person judged is never invisible');
    R.has(btext, 'Suggest again', 'and the judgement can be taken back');
    // The press adds a rule SWITCHED OFF, whatever the evidence.
    await blk.click('#programBody [data-act="block-add-suggest"][data-v="movarodeal.com"]');
    await blk.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_payout_blocks' && q._op === 'insert'
      && [].concat(q.rows || []).some((r) => r.pattern === 'movarodeal.com')), null, { timeout: 5000 });
    const sug = await blk.evaluate(() => [].concat(window.__QUERIES__.filter((q) => q.table === 'affiliate_payout_blocks' && q._op === 'insert').pop().rows)
      .find((r) => r.pattern === 'movarodeal.com'));
    R.ok('a suggestion becomes a rule that is OFF, matching the site and its subdomains on the last click',
      sug && sug.active === false && sug.kind === 'referrer_host' && sug.match_mode === 'suffix' && sug.touch === 'last');
    R.ok('and switching a rule on is still a separate press',
      !(await blk.evaluate(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_apply_payout_blocks' && q.args && q.args.__fromSuggest))));
    // "Not a leak" records the judgement and blocks nothing.
    await blk.click('#programBody [data-act="block-dismiss"][data-v="movarodeal.com"]');
    await blk.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_payout_block_dismissals' && q._op === 'insert'), null, { timeout: 5000 });
    const dism = await blk.evaluate(() => [].concat(window.__QUERIES__.filter((q) => q.table === 'affiliate_payout_block_dismissals' && q._op === 'insert').pop().rows)[0]);
    R.ok('"Not a leak" is remembered against the source and nothing else',
      dism && dism.pattern === 'movarodeal.com' && dism.kind === 'referrer_host' && !('active' in dism));
    await blk.close();

    // A workspace whose database is behind sees the rules and no Suggested
    // section -- and is told nothing failed.
    const blkNoSug = await suite.open('/v2/affiliates/index.html', blockTables,
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
        affiliate_payout_block_suggestions: () => ({ __error: { code: 'PGRST202', message: 'Could not find the function' } }) } });
    blkNoSug.on('pageerror', (e) => errors.push(e.message));
    await toBlocks(blkNoSug);
    await blkNoSug.waitForFunction(() => /Payout blocks/.test(document.getElementById('programBody')?.textContent || ''), null, { timeout: 5000 });
    const nosug = await text(blkNoSug, '#programBody');
    R.not(nosug, 'Add rule (off)', 'no suggestions before the migration');
    R.not(nosug, 'could not be read', 'and the panel does not complain about it');
    R.not(await text(blkNoSug, '#status'), 'did not load',
      'a workspace without the suggestions is not told that something failed to load');
    R.has(nosug, 'Shop App', 'the rules themselves are unaffected');
    await blkNoSug.close();

    // Records: a blocked order says which source, and an order whose
    // commission was already PAID before the rule existed does not read as
    // unpaid -- SILO never claws that back.
    const blkRec = await suite.open('/v2/affiliates/index.html', blockTables,
      { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    blkRec.on('pageerror', (e) => errors.push(e.message));
    await openRecords(blkRec);
    await recTab(blkRec, 'orders');
    await blkRec.waitForFunction(() => /#1701/.test(document.getElementById('recordsBody')?.textContent || ''), null, { timeout: 5000 });
    const brec = await text(blkRec, '#recordsBody');
    R.has(brec, 'Not paid: shop app', 'a blocked order names the source it was blocked on');
    R.has(brec, 'Approved before this rule', 'and money already approved for payout is not presented as unpaid');
    await blkRec.close();

    // A member sees the rules and none of the presses that change them.
    const blkMember = await suite.open('/v2/affiliates/index.html', blockTables,
      { ready, rpc: { can_manage_affiliate_programs: false, can_approve_affiliate_commissions: false } });
    blkMember.on('pageerror', (e) => errors.push(e.message));
    await blkMember.click('#tabs [data-tab="program"]');
    await blkMember.waitForFunction(() => /Payout blocks/.test(document.getElementById('programBody')?.textContent || ''), null, { timeout: 5000 });
    R.ok('a member is offered no press that would stop paying somebody',
      await blkMember.evaluate(() => !document.querySelector('#programBody [data-act="block-toggle"], #programBody [data-act="block-add"], #programBody [data-act="block-seed"], #programBody [data-act="block-remove"], #programBody [data-act="block-add-suggest"], #programBody [data-act="block-dismiss"], #programBody [data-act="block-undismiss"]')));
    await blkMember.close();

    // ── Product seeding, the brand's side ─────────────────────────────────
    // Requests are approved from Home in one press; Records → Products lists
    // every product with where it stands; Setup holds the offer.
    const seedTables = { ...qTables,
      affiliate_programs: [{ ...qTables.affiliate_programs[0], seeding_enabled: true, seed_discount_percent: 50, seed_multiple: 3, seed_refund_days: 14, seed_goal_days: 90 }],
      affiliate_seed_claims: [
        { id: 'sc1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, product_title: 'Snow cap', state: 'requested', requested_at: now },
        { id: 'sc2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF_Q, product_title: 'Rain shell', state: 'requested', requested_at: now },
        { id: 'sc3', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, product_title: 'Trail tee', state: 'purchased', currency: 'USD', seed_paid_cents: 2000, goal_cents: 6000, progress_cents: 4500, requested_at: now }] };
    const seed = await suite.open('/v2/affiliates/index.html', seedTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
      affiliate_seed_decide: (args) => { (window.__seedCalls = window.__seedCalls || []).push(args); return { decided: args.p_claims.length, skipped: 0 }; } } });
    seed.on('pageerror', (e) => errors.push(e.message));
    await toProgram(seed);
    R.has(await text(seed, '#overviewBody'), '2 product requests', 'Home lists product requests');
    await seed.click('#overviewBody [data-act="q-seeds"]');
    await seed.waitForFunction(() => (window.__seedCalls || []).length > 0, null, { timeout: 5000 });
    const dec = await seed.evaluate(() => window.__seedCalls[0]);
    R.eq([dec.p_claims.sort(), dec.p_approve], [['sc1', 'sc2'], true], 'one press approves every waiting request, and nothing already decided');
    R.not(await text(seed, '#affiliatesBody'), 'Snow cap', 'product requests are not on People');
    await seed.click('#overviewBody [data-act="go-tab"][data-t="records"][data-k="products"]');
    await seed.waitForFunction(() => /Snow cap/.test(document.getElementById('recordsBody')?.textContent || ''), null, { timeout: 5000 });
    const pb = await text(seed, '#recordsBody');
    R.has(pb, 'They asked for · 2', 'Records → Products opens from Home, requests first');
    R.has(pb, 'In progress · 1', 'bought products are grouped apart from requests');
    R.has(pb, '$45.00 / $60.00', 'a bought product shows its progress toward 3x what they paid');
    R.has(pb, '50% off · sell 3×', 'the offer is named once');
    // The search narrows a tick list, and Select all with it. Money's payout
    // queue moved to a table of its own (2026-12-03), so the requests queue is
    // where the plain tick list is exercised now.
    await seed.fill('#studioQ', 'snow'); await seed.waitForTimeout(400);
    R.eq(await seed.evaluate(() => [...document.querySelectorAll('#recordsBody .af-q-pick[data-q="seeds"]')].map((x) => x.dataset.id)), ['sc1'],
      'a search narrows a queue to the matching rows');
    await seed.fill('#studioQ', ''); await seed.waitForTimeout(400);
    await closeDialog(seed);
    await seed.click('#tabs [data-tab="program"]');
    await seed.waitForFunction(() => !!document.getElementById('pSeedPct'), null, { timeout: 5000 });
    await seed.fill('#pSeedPct', '40');
    await seed.press('#pSeedPct', 'Tab');
    await seed.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 });
    const sp = await seed.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch);
    R.eq([sp.seeding_enabled, sp.seed_discount_percent, sp.seed_multiple], [true, 40, 3], 'Setup saves the seeding offer');
    // A link name typed with capitals or spaces is tidied, not refused.
    await seed.fill('#pSlug', 'Testing 2');
    await seed.press('#pSlug', 'Tab');
    await seed.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.slug === 'testing-2'), null, { timeout: 5000 }).catch(() => {});
    R.ok('a link name with capitals saves lowercased', await seed.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.slug === 'testing-2')));
    R.eq(await seed.inputValue('#pSlug'), 'testing-2', 'and the field shows what was saved');
    await seed.close();
    // Before the migration there is no claims table: no seeding, and no error.
    const noSeed = await suite.open('/v2/affiliates/index.html', qTables, { ready, broken: ['affiliate_seed_claims'], rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    noSeed.on('pageerror', (e) => errors.push(e.message));
    await toProgram(noSeed);
    R.not(await text(noSeed, '#overviewBody'), 'product request', 'no seeding rows before the migration');
    R.not(await text(noSeed, '#status'), 'did not load', 'a missing seeding table is not reported as a failure');
    await noSeed.close();

    ran.push(5); }
    // ── Content, tick-box queues and Comms (20261117050000) ──────────────
    const ctTables = { ...qTables,
      affiliate_programs: [{ ...qTables.affiliate_programs[0], content_bonus_cents: 2500, outreach_subject: null, outreach_body: null }],
      affiliate_outreach_drafts: [...qTables.affiliate_outreach_drafts,
        { id: 'd4', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'approved', channel: 'dm', recipient_email: null, recipient_handle: '@samruns', subject: 'Hi', body: 'Hey! Join: {signup_link}', created_at: now }],
      affiliate_content_submissions: [
        { id: 'ct1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'file', storage_path: 'ct1/content.mp4', file_type: 'video/mp4', caption: 'Cage reel', state: 'submitted', submitted_at: now },
        { id: 'ct2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF_Q, kind: 'link', link_url: 'https://www.instagram.com/p/x/', state: 'submitted', submitted_at: now },
        { id: 'ct3', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'file', storage_path: 'ct3/content.jpg', file_type: 'image/jpeg', caption: 'Half sent', state: 'uploading', submitted_at: now }],
      affiliate_payouts: [
        { id: 'po1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, currency: 'USD', amount_cents: 900, status: 'draft', method: 'manual', created_at: now },
        { id: 'po2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF_Q, currency: 'USD', amount_cents: 700, status: 'draft', method: 'manual', created_at: now }] };
    const ctRpc = { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
      affiliate_content_decide: (args) => ({ decided: args.p_ids.length, skipped: 0, bonus_cents: args.p_decision === 'use' ? 2500 * args.p_ids.length : 0 }),
      affiliate_approve_payout: () => ({}) };
    if (part === 6) {
    const ct = await suite.open('/v2/affiliates/index.html', ctTables, { ready, rpc: ctRpc });
    ct.on('pageerror', (e) => errors.push(e.message));
    await toProgram(ct);
    R.has(await text(ct, '#overviewBody'), '2 posts', 'Home lists content waiting for review');
    await closeDialog(ct);
    await ct.click('#tabs [data-tab="share"]');
    await ct.waitForFunction(() => !!document.querySelector('#shareBody .af-ctile-media'), null, { timeout: 5000 });
    const cb = await text(ct, '#shareBody');
    R.has(cb, 'A post you buy earns $25.00', 'the bonus is named once');
    R.has(cb, 'New', 'the posts are filtered by what has happened to them');
    // A tile each for the two that landed; the caption is in the opened post.
    R.eq(await ct.$$eval('#shareBody .af-ctile', (n) => n.length), 2,
      'an upload that has not landed is not shown');
    const signed = await ct.evaluate(() => (window.__SIGNED__ || []).flat());
    R.ok('the video is drawn from a signed link to its private file', signed.includes('ct1/content.mp4'));
    // Blake's one real submission is a 29 MB video/quicktime .mov, which Chrome
    // cannot decode. A <video> that never loads keeps its 300x150 default, and
    // a percentage height does NOT resolve against a grid area for a replaced
    // element, so it used to stand 150px tall inside a 54px tile and tear the
    // row open. Nothing in a tile may be taller than the tile.
    R.ok('a post never draws outside its tile, whatever the file turns out to be',
      await ct.evaluate(() => [...document.querySelectorAll('#shareBody .af-ctile-media')].every((box) => {
        const b = box.getBoundingClientRect();
        return [...box.querySelectorAll('img, video')].every((m) => {
          const r = m.getBoundingClientRect();
          return r.height <= b.height + 1 && r.width <= b.width + 1;
        });
      })));
    // And a file the browser cannot play says what it is rather than sitting
    // there as an empty box; the file itself still opens in a new tab.
    await ct.waitForFunction(() => /Video/.test(document.querySelector('#shareBody .af-ctile-media')?.textContent || ''), null, { timeout: 5000 });
    R.ok('a video the browser cannot play is labelled, not left blank, and still opens',
      await ct.evaluate(() => !!document.querySelector('#shareBody .af-ctile-media--none')
        && document.querySelector('#shareBody .af-ctile-media')?.dataset.act === 'content-open'));
    // The assertion above can only measure what is still there, and a file the
    // browser cannot play is replaced before it can be measured -- `every()`
    // over nothing is true (review cycle 1). So measure a post that really
    // loads: a 100x200 photo, which is taller than any tile it can sit in.
    {
      // A real 100x200 PNG, generated: a photo taller than any tile.
      const TALL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGQAAADICAIAAACRXtOWAAABRUlEQVR4nO3QQQkAMAzAwAqrfyZrFvYLg4MICDdnV49NfvBRsGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVt4FuC+tsCKZ3gMAAAAASUVORK5CYII=', 'base64');
      await suite.context.route('https://fixture.local/signed/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: TALL }));
      const loadTables = { ...ctTables,
        // A creator photo that is itself 100x200: the post is what the tile is
        // about, so their picture may never be the big image on it
        // (Blake 2026-11-23).
        affiliates: ctTables.affiliates.map((x) => ({ ...x, photo_url: 'https://fixture.local/signed/avatar.png' })),
        affiliate_content_submissions: [
          { id: 'ct1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF,
            kind: 'file', storage_path: 'ct1/shot.png', file_type: 'image/png', caption: 'Wearing it today',
            state: 'submitted', submitted_at: now },
          { id: 'ct2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF,
            kind: 'file', storage_path: 'ct2/shot.png', file_type: 'image/png', caption: 'Second post',
            state: 'submitted', submitted_at: now }] };
      const lp = await suite.open('/v2/affiliates/index.html', loadTables, { ready, rpc: ctRpc });
      lp.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(lp);
      await lp.click('#tabs [data-tab="share"]');
      await lp.waitForSelector('#shareBody [data-act="share-tab"][data-k="content"]', { timeout: 5000 });
      await lp.click('#shareBody [data-act="share-tab"][data-k="content"]');
      await lp.waitForFunction(() => {
        const i = document.querySelector('#shareBody .af-ctile-media img');
        return !!i && i.complete && i.naturalHeight > 0;
      }, null, { timeout: 5000 });
      const fit = await lp.evaluate(() => {
        const media = [...document.querySelectorAll('#shareBody .af-ctile-media img, #shareBody .af-ctile-media video')];
        return { n: media.length, natural: media[0]?.naturalHeight || 0, over: media.filter((m) => {
          const b = m.closest('.af-ctile-media').getBoundingClientRect();
          const r = m.getBoundingClientRect();
          return r.height > b.height + 1 || r.width > b.width + 1;
        }).length };
      });
      R.ok('a post that really loads is bigger than its tile and still fits inside it',
        fit.n > 0 && fit.natural > 100 && fit.over === 0);
      // A hundred posts are reviewed at once, so the tiles sit across the
      // width rather than one per line (Blake 2026-11-23).
      const grid = await lp.evaluate(() => {
        const q = document.querySelector('#shareBody .af-q--grid');
        const rows = [...document.querySelectorAll('#shareBody .af-q--grid .af-q-row')];
        return { display: q && getComputedStyle(q).display, n: rows.length,
          tops: new Set(rows.map((r) => Math.round(r.getBoundingClientRect().top))).size,
          width: rows[0] ? Math.round(rows[0].getBoundingClientRect().width) : 0 };
      });
      R.ok('posts sit side by side across the width, not one per line',
        grid.display === 'grid' && grid.n === 2 && grid.tops === 1 && grid.width > 0 && grid.width < 320);
      // The creator's own picture is a thumbnail beside their name. It used to
      // be the only photo on the page in no wrapper, and drew at full size.
      const pic = await lp.evaluate(() => {
        const ph = document.querySelector('#shareBody .af-ctile-who .af-avatar-photo');
        const media = document.querySelector('#shareBody .af-ctile-media');
        if (!ph || !media) return null;
        const a = ph.getBoundingClientRect(); const m = media.getBoundingClientRect();
        return { wrapped: !!ph.closest('.af-list-thumb'), h: a.height, w: a.width, mh: m.height };
      });
      R.ok('the creator photo is a thumbnail, never the big image on the tile',
        !!pic && pic.wrapped && pic.h <= 24 && pic.w <= 24 && pic.h < pic.mh);
      // Clicking the post opens it, big, with that one post's decisions.
      await lp.click('#shareBody .af-ctile-media');
      await lp.waitForFunction(() => document.getElementById('afDialog')?.open
        && /Wearing it today/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
      const open = await lp.evaluate(() => {
        const img = document.querySelector('#afDialogBody .af-copen-media img');
        const tile = document.querySelector('#shareBody .af-ctile-media img');
        return { big: img ? img.getBoundingClientRect().height : 0,
          tile: tile ? tile.getBoundingClientRect().height : 0,
          keep: !!document.querySelector('#afDialogBody [data-act="content-decide"][data-k="approve"]') };
      });
      R.ok('the opened post is bigger than its tile and offers that post\'s decisions',
        open.big > open.tile && open.keep);
      await lp.click('#afDialogBody [data-act="content-decide"][data-k="approve"]');
      await lp.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_content_decide'), null, { timeout: 5000 });
      const one = await lp.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_content_decide').pop().args);
      R.eq([one.p_ids, one.p_decision], [['ct1'], 'approve'], 'a decision taken on the opened post is about that post alone');
      await lp.close();
      await suite.context.unroute('https://fixture.local/signed/**');
    }
    // ── The content view: numbers, sort, Buy, Offer, list (20261125230000) ──
    {
      const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      await suite.context.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG1 }));
      const PU = '44444444-4444-4444-8444-444444444444';
      const vTables = { ...ctTables,
        affiliates: ctTables.affiliates.map((x) => (x.id === AFF ? { ...x, handle: '@patruns' } : x)),
        affiliate_prospects: [...ctTables.affiliate_prospects,
          { id: PU, company_entity_id: CO, program_id: PROG, display_name: 'Uma Pitches', platform: 'youtube', handle: '@umapitches', status: 'new', source: 'serp', collected_at: now, evidence: {} }],
        affiliate_content_submissions: [
          { id: 'y1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', state: 'submitted', submitted_at: '2026-11-20T00:00:00Z',
            view_count: 12400, like_count: 600, comment_count: 45, duration_seconds: 72, thumbnail_url: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg', stats_source: 'youtube_api', stats_at: now },
          { id: 'y2', company_entity_id: CO, program_id: PROG, affiliate_id: AFF_Q, kind: 'link', link_url: 'https://www.tiktok.com/@pat/video/1', state: 'approved', submitted_at: '2026-11-24T00:00:00Z' },
          { id: 'y3', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: 'https://youtu.be/bbbbbbbbbbb', state: 'used', bonus_cents: 35000, currency: 'USD', submitted_at: '2026-11-10T00:00:00Z' },
          { id: 'y4', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: 'https://www.youtube.com/shorts/ccccccccccc', state: 'submitted', submitted_at: '2026-11-22T00:00:00Z' }] };
      const vRpc = { ...ctRpc, affiliate_content_offer: (args) => ({ id: args.p_id, offer_state: args.p_cents ? 'open' : 'withdrawn' }) };
      const vp = await suite.open('/v2/affiliates/index.html', vTables, { ready, rpc: vRpc });
      vp.on('pageerror', (e) => errors.push(e.message));
      const statsAsked = [];
      const chatAsked = [];
      await vp.route('**/functions/v1/affiliate-research', (route) => { statsAsked.push(JSON.parse(route.request().postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 1, updated: 0 }) }); });
      await vp.route('**/functions/v1/silo-chat', (route) => {
        chatAsked.push(JSON.parse(route.request().postData() || '{}'));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          answer: `Uma fits the launch, and **Pat** already sells.\n\n\`\`\`silo-people\nprospect ${PU} | pitching videos, 40K subscribers\naffiliate ${AFF} | top seller last month\nprospect 99999999-9999-4999-8999-999999999999 | made up\n\`\`\``,
          queries_run: ['select * from public.affiliate_prospects where status = \'new\'', 'select sum(x) from sales_by_day'] }) });
      });
      await closeDialog(vp);
      await vp.click('#tabs [data-tab="share"]');
      await vp.waitForSelector('#shareBody [data-act="share-tab"][data-k="content"]', { timeout: 5000 });
      await vp.click('#shareBody [data-act="share-tab"][data-k="content"]');
      await vp.click('#shareBody [data-act="content-filter"][data-f="all"]');
      await vp.waitForFunction(() => document.querySelectorAll('#shareBody .af-ctile').length === 4, null, { timeout: 5000 });
      const tiles = await vp.$$eval('#shareBody .af-q-row', (rows) => rows.map((r) => r.textContent.replace(/\s+/g, ' ').trim()));
      R.ok('newest first by default', /TikTok/.test(tiles[0]));
      const y1 = tiles.find((t) => /12K views/.test(t)) || '';
      R.has(y1, '12K views · 5.2% eng.', 'a YouTube post shows the views and the pooled engagement SILO read');
      R.has(y1, '1:12', 'and its length on the picture');
      R.has(y1, '@patruns', 'the creator by their handle');
      R.not(tiles[0], 'views', 'a TikTok post has no numbers SILO can read, so none are shown, not 0');
      R.ok('a bought post says what it cost', tiles.some((t) => /✓ Purchased \$350\.00/.test(t)));
      R.ok('a bought post offers no Buy or Offer', !(await vp.$('#shareBody .af-q-row:has(.bcn-pill--pos) [data-act="content-offer-open"]')));
      R.eq(statsAsked.filter((b) => b.action === 'content_stats').length, 1, 'the YouTube post without numbers is asked about once');
      R.eq((statsAsked.find((b) => b.action === 'content_stats')?.ids || []).slice().sort(), ['y3', 'y4'], 'for the posts on this screen only, so another program cannot use up its turn');
      // A program with more unmeasured posts than one request holds: every one gets a turn.
      {
        const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link',
          link_url: `https://youtu.be/m${String(i).padStart(10, '0')}`, state: 'submitted', submitted_at: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00Z` }));
        const mp = await suite.open('/v2/affiliates/index.html', { ...vTables, affiliate_content_submissions: many }, { ready, rpc: vRpc });
        mp.on('pageerror', (e) => errors.push(e.message));
        const mAsked = [];
        await mp.route('**/functions/v1/affiliate-research', (route) => { mAsked.push(JSON.parse(route.request().postData() || '{}')); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checked: 50, updated: 0 }) }); });
        await closeDialog(mp);
        await mp.click('#tabs [data-tab="share"]');
        await mp.waitForSelector('#shareBody [data-act="share-tab"][data-k="content"]', { timeout: 5000 });
        await mp.click('#shareBody [data-act="share-tab"][data-k="content"]');
        await mp.click('#shareBody [data-act="content-filter"][data-f="all"]');
        await mp.waitForFunction(() => document.querySelectorAll('#shareBody .af-ctile').length > 0, null, { timeout: 5000 });
        await mp.waitForTimeout(400);
        const calls = mAsked.filter((b) => b.action === 'content_stats').map((b) => b.ids || []);
        R.eq(calls.map((c) => c.length), [50, 10], 'sixty unmeasured posts are asked about in two batches, at most 50 each');
        R.eq(new Set(calls.flat()).size, 60, 'and every one of them gets a turn, once');
        await mp.close();
      }
      await vp.selectOption('#contentSort', 'views');
      await vp.waitForFunction(() => /12K views/.test(document.querySelector('#shareBody .af-q-row')?.textContent || ''), null, { timeout: 5000 });
      R.ok('Most viewed puts the measured post first and the unmeasured ones after it', true);
      if (process.env.CONTENT_SHOT) { await vp.setViewportSize({ width: 1280, height: 900 }); await vp.waitForTimeout(300); await (await vp.$('#shareBody')).screenshot({ path: process.env.CONTENT_SHOT }); }
      // Offer a price for the TikTok post.
      await vp.click('#shareBody [data-act="content-offer-open"][data-id="y2"]');
      await vp.waitForFunction(() => !!document.getElementById('offerAmt'), null, { timeout: 5000 });
      await vp.fill('#offerAmt', '350');
      await vp.click('#afDialogBody [data-act="content-offer"]');
      await vp.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_content_offer'), null, { timeout: 5000 });
      const off = await vp.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_content_offer').pop().args);
      R.eq([off.p_id, off.p_cents], ['y2', 35000], 'an offer sends that one post and the price in cents');
      await vp.waitForFunction(() => /Offer of \$350\.00 sent/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      await closeDialog(vp);
      // The list.
      await vp.click('#shareBody [data-act="content-view"][data-v="list"]');
      await vp.waitForSelector('#shareBody table.bcn-table', { timeout: 5000 });
      const head = await vp.$$eval('#shareBody table.bcn-table thead th', (n) => n.map((x) => x.textContent.trim()));
      R.ok('the list has views, engagement and length columns', ['Views', 'Eng.', 'Length'].every((h) => head.includes(h)));
      await vp.click('#shareBody [data-act="content-view"][data-v="tiles"]');

      // Ask SILO from the Studio: rows of real people with this page's buttons.
      // It lives behind the header's ··· now (Blake 2026-12-15).
      R.ok('the Ask SILO bar starts folded away', await vp.evaluate(() => document.getElementById('askBar').hidden));
      await vp.click('#btnAskToggle');
      R.ok('··· opens it', await vp.evaluate(() => !document.getElementById('askBar').hidden && document.getElementById('btnAskToggle').getAttribute('aria-expanded') === 'true'));
      await vp.fill('#askQ', 'who should push the next launch?');
      await vp.click('#askGo');
      await vp.waitForFunction(() => !!document.querySelector('#askBody .af-ask-row'), null, { timeout: 8000 });
      const sent = chatAsked.pop();
      R.eq([sent.workflow, sent.company_entity_id], ['affiliate_studio', CO], 'asked as Affiliate Studio, for this company');
      const ask = await text(vp, '#askBody');
      R.has(ask, 'Uma fits the launch', 'the answer is shown');
      R.not(ask, 'silo-people', 'without the block it carried');
      R.eq(await vp.$$eval('#askBody .af-ask-row', (n) => n.length), 2, 'one row per person the page holds');
      R.has(ask, '1 named person is not on this page', 'an id the page does not hold is dropped, and says so');
      R.has(ask, 'Affiliate Studio', 'it says what it read');
      if (process.env.ASK_SHOT) { await vp.evaluate(() => window.scrollTo(0, 0)); await (await vp.$('#askBar')).screenshot({ path: process.env.ASK_SHOT }); }
      R.ok('a found creator gets Shortlist, a press away', !!(await vp.$(`#askBody [data-act="prospect-status"][data-id="${PU}"][data-s="approved"]`)));
      await vp.click(`#askBody [data-act="prospect-status"][data-id="${PU}"][data-s="rejected"]`);
      await vp.waitForFunction((id) => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'rejected'), PU, { timeout: 5000 });
      R.ok('Not a fit from an answer is the same write as from Discovery', true);
      await vp.close();

      // Without payout approval: no Buy at a price and no Offer.
      const np = await suite.open('/v2/affiliates/index.html', vTables, { ready, rpc: { ...vRpc, can_approve_affiliate_commissions: false } });
      np.on('pageerror', (e) => errors.push(e.message));
      await np.route('**/functions/v1/affiliate-research', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"checked":0,"updated":0}' }));
      await closeDialog(np);
      await np.click('#tabs [data-tab="share"]');
      await np.waitForSelector('#shareBody [data-act="share-tab"][data-k="content"]', { timeout: 5000 });
      await np.click('#shareBody [data-act="share-tab"][data-k="content"]');
      await np.waitForSelector('#shareBody .af-ctile', { timeout: 5000 });
      R.ok('a manager without payout approval is offered neither Buy nor Offer',
        !(await np.$('#shareBody [data-act="content-offer-open"]')) && !(await np.$('#shareBody [data-act="content-decide"][data-k="use"]')));
      await np.close();
      await suite.context.unroute('https://i.ytimg.com/**');
    }
    R.ok('nothing moves until something is ticked', !(await ct.$('#shareBody [data-act="q-content-use"]')));
    await ct.click('#shareBody [data-act="q-all"][data-q="content"]');
    await ct.click('#shareBody [data-act="q-content-use"]');
    await ct.click('#shareBody [data-act="q-content-use"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_content_decide'), null, { timeout: 5000 });
    const cd = await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_content_decide').pop().args);
    R.eq([cd.p_ids.slice().sort(), cd.p_decision], [['ct1', 'ct2'], 'use'], 'Use selected uses exactly the ticked pieces');
    await ct.waitForFunction(() => /\$50\.00 in bonuses/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
    R.ok('and says what it added to the next payout', true);
    // Comms: the message queue, ticked one at a time.
    await closeDialog(ct);
    await openPlace(ct, 'comms');
    await ct.waitForFunction(() => !!document.querySelector('#outreachBody .af-surface'), null, { timeout: 5000 });
    await toQueue(ct);
    await ct.waitForFunction(() => !!document.querySelector('#outreachBody [data-act="q-pick"][data-q="msgs"]'), null, { timeout: 5000 });
    await ct.click('#outreachBody [data-act="q-pick"][data-q="msgs"][data-id="d1"]');
    if (process.env.OUTREACH_ROWS_SHOT) { await ct.setViewportSize({ width: 1280, height: 700 }); await (await ct.$('#outreachBody')).screenshot({ path: process.env.OUTREACH_ROWS_SHOT }); }
    // Queue to send is the way back for a draft the database refused to
    // queue when the person reached out. It is offered only because one is
    // on this list; there is no approval step to walk through otherwise.
    await ct.click('#outreachBody [data-act="q-msg-ok"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'), null, { timeout: 5000 });
    const mu = await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update').pop());
    R.eq((mu.filters.find((f) => f.op === 'in' && f.col === 'id') || {}).vals, ['d1'], 'it queues only the ticked message');
    R.ok('and only while it is still a draft', mu.filters.some((f) => f.op === 'eq' && f.col === 'state' && f.val === 'draft'));
    // A message somebody sent by hand is marked from the draft itself, in one
    // press: the ordinary case used to need an approval first, and a draft
    // nobody marked sat in this queue for weeks (Blake 2026-11-24).
    await ct.waitForFunction(() => !!document.querySelector('#outreachBody [data-act="draft-sent-now"]'), null, { timeout: 5000 });
    await ct.click('#outreachBody [data-act="draft-sent-now"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'), null, { timeout: 5000 });
    const hand = await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent').pop());
    R.ok('marking a draft sent records the approval and the send together, with evidence',
      !!hand.patch.approved_by && !!hand.patch.approved_at && !!hand.patch.sent_marked_by && !!String(hand.patch.sent_evidence || '').trim());
    R.ok('and only moves a row still in the state it was read in',
      hand.filters.some((f) => f.op === 'eq' && f.col === 'state' && ['draft', 'approved', 'exported'].includes(f.val)));
    R.not(await text(ct, '#outreachBody'), 'Emails to affiliates', 'with no affiliate emails yet, that view is not offered');
    R.not(await text(ct, '#outreachBody'), 'Nothing sent yet', 'and no empty box says so');
    await commsMenu(ct, 'template');
    await ct.fill('#tplBody', 'Hey {name}: {signup_link}');
    await ct.click('#outreachBody [data-act="tpl-save"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update'), null, { timeout: 5000 });
    R.eq((await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_programs' && q._op === 'update').pop().patch)).outreach_body, 'Hey {name}: {signup_link}', 'the template is saved from Comms');
    // Typing survives a chip swap: both forms live in this body, and the
    // editor and the template are rebuilt from the saved row (review 2026-11-20).
    await ct.fill('#tplBody', 'Typed, not saved: {signup_link}');
    await ct.fill('#tplSubject', 'Typed subject');
    // Left by a chip (the comms-tab path)...
    await commsChip(ct, 'lane');
    await commsMenu(ct, 'template');
    R.eq(await ct.inputValue('#tplBody'), 'Typed, not saved: {signup_link}', 'an unsaved template survives leaving its view and coming back');
    R.eq(await ct.inputValue('#tplSubject'), 'Typed subject', 'and so does its subject');
    // ...and by the ··· menu, which re-renders the whole page to open.
    await toQueue(ct);
    await commsMenu(ct, 'template');
    R.eq(await ct.inputValue('#tplBody'), 'Typed, not saved: {signup_link}', 'and leaving through the menu keeps it too');
    await ct.click('#outreachBody [data-act="comms-tab"][data-k="template"]');
    R.eq(await ct.inputValue('#tplBody'), 'Typed, not saved: {signup_link}', 'and clicking the chip it is already on changes nothing');
    await ct.click('#outreachBody [data-act="tpl-save"]');
    await ct.waitForFunction(() => /Template saved/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
    // A creator with no email: the person sends a DM by hand, SILO sends
    // nothing. One tap copies it, opens their account and records the send
    // (Blake 2026-12-02: the DM path is manual and marking it sent is a chore).
    await toQueue(ct);
    const dmBody = await text(ct, '#outreachBody');
    R.has(dmBody, 'Message them on', 'a creator with no email says where to message them, on the one list');
    R.has(dmBody, 'Join: http', 'with open applications the DM carries the application link');
    // ...and the row says WHICH link it carries, which is the question a
    // generic link in a copied message raises (Blake 2026-12-07).
    R.has(dmBody, 'Application link', 'a DM row names the link its message carries');
    R.has(dmBody, 'They apply', 'and where that link leads');
    R.ok('never a placeholder', !(await ct.evaluate(() => {
      const b = document.querySelector('#outreachBody [data-act="dm-send-open"]');
      return (b.closest('tr') || b.closest('article')).textContent;
    })).includes('{signup_link}'));
    await ct.evaluate(() => {
      window.__COPIED__ = null; window.__OPENED__ = null;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.__COPIED__ = x; } } });
      window.open = (u) => { window.__OPENED__ = u; return null; };
    });
    await ct.click('#outreachBody [data-act="dm-send-open"][data-id="d4"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'), null, { timeout: 5000 });
    const dmu = await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent').pop());
    R.ok('one tap copies the message', /Join: http/.test(await ct.evaluate(() => window.__COPIED__ || '')));
    R.ok('and records the DM as where it was sent', /^Sent by DM on /.test(dmu.patch.sent_evidence) && dmu.filters.some((f) => f.col === 'id' && f.val === 'd4'));
    R.ok('and only while it was still approved', dmu.filters.some((f) => f.col === 'state' && f.val === 'approved'));
    // Undo is on the row it was sent from, and clears the stamps rather than
    // leaving a send on the record that did not happen.
    await ct.waitForFunction(() => !!document.querySelector('#outreachBody [data-act="draft-sent-undo"][data-id="d4"]'), null, { timeout: 5000 });
    await ct.click('#outreachBody [data-act="draft-sent-undo"][data-id="d4"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'approved' && q.patch?.sent_marked_at === null), null, { timeout: 5000 });
    const undone = await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.sent_marked_at === null).pop());
    R.ok('Undo puts it back and clears who marked it, when, and the evidence',
      undone.patch.state === 'approved' && undone.patch.sent_marked_by === null && undone.patch.sent_evidence === null
      && undone.filters.some((f) => f.col === 'state' && f.val === 'sent'));
    // ── Outreach is a LINE, one person at a time (Blake 2026-12-11) ──────
    // "They would like to see a linear progression rather than hopping
    // between queues. DMs harder to facilitate than emails. marking something
    // as sent not clear." So: one card, who fires it said on the card, and
    // one button that acts and brings up the next person.
    {
      const lnPr = (id, name, extra) => ({ id, company_entity_id: CO, program_id: PROG, display_name: name, platform: 'instagram', collected_at: now, evidence: {}, ...extra });
      const laneTables = { ...ctTables,
        affiliate_prospects: [
          lnPr('p-ada', 'Ada Email', { handle: '@adaemail', contact_email: 'ada@creator.invalid', source: 'serp', status: 'approved' }),
          lnPr('p-bea', 'Bea Social', { handle: '@beasocial', profile_url: 'https://www.instagram.com/beasocial', contact_email: null, source: 'serp', status: 'approved' }),
          lnPr('p-cy', 'Cy Applies', { handle: '@cyapplies', contact_email: 'cy@creator.invalid', source: 'applied', status: 'new', evidence: { note: 'I post every week' } })],
        affiliate_outreach_drafts: [
          { id: 'L1', company_entity_id: CO, program_id: PROG, prospect_id: 'p-ada', state: 'approved', channel: 'email', recipient_email: 'ada@creator.invalid', subject: 'Partner with us?', body: 'Hi Ada, join here: {signup_link}', created_at: '2026-12-01T00:00:00Z' },
          { id: 'L2', company_entity_id: CO, program_id: PROG, prospect_id: 'p-bea', state: 'approved', channel: 'dm', recipient_email: null, recipient_handle: '@beasocial', subject: 'Hi', body: 'Hey Bea, join here: {signup_link}', created_at: '2026-12-02T00:00:00Z' }] };
      const ln = await suite.open('/v2/affiliates/index.html', laneTables, { ready, rpc: ctRpc,
        edge: { 'affiliate-invite': { status: 200, body: { signup_url: 'https://get-silo.invalid/join?t=lane', expires_at: '2026-12-31T00:00:00Z' } } } });
      ln.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ln);
      await openPlace(ln, 'comms');
      await ln.waitForFunction(() => !!document.querySelector('#outreachBody .af-lane'), null, { timeout: 5000 });
      // THE POINT OF THE WHOLE CHANGE: three people are waiting and the page
      // shows one of them.
      R.eq(await ln.$$eval('#outreachBody .af-lane', (n) => n.length), 1, 'three people are waiting and exactly one card is on screen');
      R.eq(await ln.$$eval('#outreachBody .af-lane .bcn-btn--primary', (n) => n.length), 1, 'with one button that acts');
      R.ok('and no channel chips to choose between', !(await ln.$('#outreachBody [data-act="send-filter"]')));
      // An applicant is at the front: they are waiting on a person, not on a
      // send. The Applied chip is gone, they are a card in the same line.
      const app = await text(ln, '#outreachBody .af-lane');
      R.has(app, 'Cy Applies', 'somebody who applied comes up first');
      R.has(app, 'Applied', 'badged for what they are');
      R.has(app, 'I post every week', 'with what they said');
      R.has(app, '1 of 3', 'and the line says where you are in it');
      R.ok('their button emails the invite', !!(await ln.$('#outreachBody [data-act="prospect-status"][data-id="p-cy"][data-s="approved"]')));
      // Skip is for later, not never: nothing is written, and the next person
      // comes up.
      await ln.click('#outreachBody [data-act="lane-skip"]');
      await ln.waitForFunction(() => /Ada Email/.test(document.getElementById('outreachBody')?.textContent || ''), null, { timeout: 5000 });
      R.ok('Skip writes nothing at all', !(await ln.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update'))));
      if (process.env.LANE_SHOT) { await ln.setViewportSize({ width: 1280, height: 800 }); await (await ln.$('#outreachBody')).screenshot({ path: process.env.LANE_SHOT }); }
      const mail = await text(ln, '#outreachBody .af-lane');
      R.has(mail, 'Partner with us?', 'an email card shows the subject that will go out');
      R.has(mail, 'their own sign-up link', 'and names the personal link the send will mint');
      R.not(mail, '{signup_link}', 'never the placeholder');
      // The question Blake asked: what does SILO do, what do I do, and who
      // marks it off. It is on the card, in the page's own chips.
      const work = await ln.$$eval('#outreachBody .af-lane .af-chain i', (n) => n.map((e) => `${e.className}|${e.textContent}`));
      R.ok('the card says SILO writes it and mints the link', work.some((w) => /is-auto/.test(w) && /SILO writes it/.test(w)));
      R.ok('that the person sends it from their own mailbox', work.some((w) => /is-you/.test(w) && /your mailbox/.test(w)));
      R.ok('and that SILO does the marking off', work.some((w) => /is-auto/.test(w) && /marks it sent/.test(w)));
      await ln.evaluate(() => {
        window.__COPIED__ = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.__COPIED__ = x; } } });
      });
      await ln.click('#outreachBody .af-lane [data-act="draft-copy-send"]');
      await ln.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'), null, { timeout: 5000 });
      R.has(await ln.evaluate(() => window.__COPIED__ || ''), 'https://get-silo.invalid/join?t=lane', 'one press copies the message with the real link in it');
      // Auto-advance: the next person is on screen without another press, and
      // the one just sent keeps its minute of Undo as a single line.
      await ln.waitForFunction(() => /Bea Social/.test(document.getElementById('outreachBody')?.textContent || ''), null, { timeout: 5000 });
      R.eq(await ln.$$eval('#outreachBody .af-lane', (n) => n.length), 1, 'the next person comes up on her own, still one card');
      R.ok('the send that just happened is one line with Undo on it', !!(await ln.$('#outreachBody .af-lane-sent [data-act="draft-sent-undo"][data-id="L1"]')));
      const dm = await text(ln, '#outreachBody .af-lane');
      R.has(dm, 'Bea Social', 'the DM card is the next person');
      R.has(dm, 'You paste and send it in Instagram', 'and says the one step SILO cannot reach');
      R.ok('with the button that copies it and opens their account', !!(await ln.$('#outreachBody .af-lane [data-act="dm-send-open"][data-id="L2"]')));
      // They answered the DM with an address: it goes on the person and their
      // waiting message becomes an email, so the same card sends it next.
      R.ok('the DM card takes their email', !!(await ln.$('#outreachBody .af-lane #laneEmail')) && !!(await ln.$('#outreachBody .af-lane [data-act="lane-add-email"][data-id="L2"]')));
      const prospectWrites = () => ln.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_prospects' && q._op === 'update').length);
      const beforeBad = await prospectWrites();
      await ln.fill('#outreachBody #laneEmail', 'not an address');
      await ln.click('#outreachBody .af-lane [data-act="lane-add-email"][data-id="L2"]');
      await ln.waitForFunction(() => /not valid/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.eq(await prospectWrites(), beforeBad, 'a mistyped address writes nothing');
      await ln.fill('#outreachBody #laneEmail', ' Bea@Creator.invalid ');
      await ln.click('#outreachBody .af-lane [data-act="lane-add-email"][data-id="L2"]');
      await ln.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.channel === 'email'), null, { timeout: 5000 });
      const onPerson = await ln.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_prospects' && q._op === 'update').pop());
      R.ok('the address goes on the person, tidied', onPerson.patch.contact_email === 'bea@creator.invalid' && onPerson.filters.some((f) => f.col === 'id' && f.val === 'p-bea'));
      const moved = await ln.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.channel === 'email').pop());
      R.ok('and their waiting message becomes an email to it', moved.patch.recipient_email === 'bea@creator.invalid' && moved.filters.some((f) => f.col === 'prospect_id' && f.val === 'p-bea'));
      R.has(await text(ln, '#status'), 'now goes to bea@creator.invalid', 'and the page says so');
      // The real order of things (review of #1667): the DM goes first and is
      // marked sent, and their reply with an address comes days later. The
      // sent DM waits at the back of the line for it, and the address writes
      // a NEW email message rather than rewriting the DM that went.
      {
        const sentAt = new Date(Date.now() - 2 * 86400000).toISOString();
        const askTables = { ...laneTables,
          affiliate_programs: laneTables.affiliate_programs.map((pg) => ({ ...pg, intake_mode: 'invite_only' })),
          affiliate_prospects: [lnPr('p-dee', 'Dee Replies', { handle: '@deereplies', profile_url: 'https://www.instagram.com/deereplies', contact_email: null, source: 'serp', status: 'invited' })],
          affiliate_outreach_drafts: [{ id: 'L3', company_entity_id: CO, program_id: PROG, prospect_id: 'p-dee', state: 'sent', channel: 'dm', recipient_email: null, recipient_handle: '@deereplies',
            subject: 'Hi', body: 'Hey Dee, reply with your email', created_at: sentAt, sent_marked_at: sentAt, sent_marked_by: 'test-user', sent_evidence: 'Sent by DM on Instagram' }] };
        const ak = await suite.open('/v2/affiliates/index.html', askTables, { ready, rpc: ctRpc });
        ak.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(ak);
        await openPlace(ak, 'comms');
        await ak.waitForFunction(() => !!document.querySelector('#outreachBody .af-lane'), null, { timeout: 5000 });
        const card = await text(ak, '#outreachBody .af-lane');
        R.has(card, 'Dee Replies', 'a DM that asked for their email is still in the line');
        R.has(card, 'Waiting on their email', 'waiting for the address they reply with');
        await fillLaneEmail(ak, 'dee@creator.invalid');
        await ak.click('#outreachBody .af-lane [data-act="lane-add-email"][data-id="L3"]');
        await ak.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 });
        const made = await ak.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').pop());
        const row = Array.isArray(made.rows) ? made.rows[0] : made.rows;
        R.ok('their reply writes a new email message to that address', row.channel === 'email' && row.recipient_email === 'dee@creator.invalid' && row.prospect_id === 'p-dee');
        R.ok('and the DM that went is left as it was', !(await ak.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.channel === 'email'))));
        R.has(await text(ak, '#status'), 'is next in the line', 'and the page says it is next');
        await ak.close();
        // The database refuses to queue it (they are on the do-not-contact
        // list now): the address is kept, and the page does not say it is
        // ready to send (review of #1667, cycle 2).
        const ak2 = await suite.open('/v2/affiliates/index.html', askTables, { ready, rpc: ctRpc });
        ak2.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(ak2);
        await openPlace(ak2, 'comms');
        await ak2.waitForFunction(() => !!document.querySelector('#outreachBody #laneEmail'), null, { timeout: 5000 });
        await ak2.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = (table, patch) => (table === 'affiliate_outreach_drafts' && patch?.state === 'approved' ? [] : undefined); });
        await fillLaneEmail(ak2, 'dee@creator.invalid');
        await ak2.click('#outreachBody .af-lane [data-act="lane-add-email"][data-id="L3"]');
        await ak2.waitForFunction(() => /could not be queued/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
        R.not(await text(ak2, '#status'), 'is next in the line', 'a refused email is never called ready to send');
        await ak2.close();
        // The same, from the person's own page (Blake 2026-12-15): Edit,
        // add the email they found, and their next message is an email.
        const pe = await suite.open('/v2/affiliates/index.html', askTables, { ready, rpc: ctRpc });
        pe.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(pe);
        await pe.click('#tabs [data-tab="people"]');
        if (await pe.$('#peopleBody [data-act="people-line"]')) await pe.click('#peopleBody [data-act="people-line"]');
        await pe.waitForSelector('#peopleTable', { timeout: 5000 });
        await pe.click('#peopleTable tr[data-key="p-dee"] [data-act="person-open"]');
        await pe.waitForSelector('#personPage [data-act="prospect-edit"][data-id="p-dee"]', { timeout: 5000 });
        R.ok('a person page has Edit', true);
        await pe.click('#personPage [data-act="prospect-edit"][data-id="p-dee"]');
        await pe.waitForSelector('#afDialog #epEmail', { timeout: 5000 });
        await pe.fill('#afDialog #epEmail', 'dee@creator.invalid');
        // The first queue fails; the email is saved anyway, and Save again
        // queues it (the email no longer looks "new" by then).
        await pe.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'affiliate_outreach_drafts', code: 'XX000', times: 1 }]; });
        await pe.click('#afDialog [data-act="prospect-save"]');
        await pe.waitForFunction(() => /could not be queued/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        R.ok('a failed queue says the email was saved and Save again queues it', /Saved, but their email could not be queued/.test(await pe.evaluate(() => document.querySelector('#status')?.textContent || '')));
        const peTries = await pe.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').length);
        if (!(await pe.$('#afDialog [data-act="prospect-save"]'))) {
          await pe.click('#personPage [data-act="prospect-edit"][data-id="p-dee"]');
          await pe.waitForSelector('#afDialog #epEmail', { timeout: 5000 });
        }
        await pe.fill('#afDialog #epEmail', 'dee@creator.invalid');
        await pe.click('#afDialog [data-act="prospect-save"]');
        await pe.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').length > n, peTries, { timeout: 5000 }).catch(() => {});
        const peMade = await pe.evaluate((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').slice(n).pop(), peTries);
        const peRow = peMade ? (Array.isArray(peMade.rows) ? peMade.rows[0] : peMade.rows) : null;
        R.ok('Edit with a found email on a DM-only person queues an email to them', !!peRow && peRow.channel === 'email' && peRow.recipient_email === 'dee@creator.invalid'
          && await pe.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.contact_email === 'dee@creator.invalid')));
        await pe.close();
        // The message is written but its approval is refused: Save says so
        // and points at the queue, rather than a bare "Saved.".
        const ph = await suite.open('/v2/affiliates/index.html', askTables, { ready, rpc: ctRpc });
        ph.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(ph);
        await ph.click('#tabs [data-tab="people"]');
        if (await ph.$('#peopleBody [data-act="people-line"]')) await ph.click('#peopleBody [data-act="people-line"]');
        await ph.waitForSelector('#peopleTable', { timeout: 5000 });
        await ph.click('#peopleTable tr[data-key="p-dee"] [data-act="person-open"]');
        await ph.click('#personPage [data-act="prospect-edit"][data-id="p-dee"]');
        await ph.waitForSelector('#afDialog #epEmail', { timeout: 5000 });
        await ph.fill('#afDialog #epEmail', 'dee@creator.invalid');
        await ph.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = (t) => (t === 'affiliate_outreach_drafts' ? [] : undefined); });
        await ph.click('#afDialog [data-act="prospect-save"]');
        await ph.waitForFunction(() => /Saved/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        R.ok('a written email whose approval is refused is named, with where to approve it', /could not be queued to send: approve it on the Message queue/.test(await ph.evaluate(() => document.querySelector('#status')?.textContent || '')));
        await ph.close();
        // Somebody who joined is edited on their affiliate record; their email,
        // which is their sign-in and payouts, is not offered once they joined.
        const ae = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
        ae.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(ae);
        await ae.click('#tabs [data-tab="people"]');
        if (await ae.$('#peopleBody [data-act="people-line"]')) await ae.click('#peopleBody [data-act="people-line"]');
        await ae.waitForSelector('#peopleTable', { timeout: 5000 });
        await ae.click('#peopleTable tr:has-text("Pat Trails") [data-act="person-open"]');
        await ae.waitForSelector('#personPage [data-act="aff-edit"]', { timeout: 5000 });
        await ae.click('#personPage [data-act="aff-edit"]');
        await ae.waitForSelector('#afDialog #eaName', { timeout: 5000 });
        R.ok('a joined affiliate\'s email is not editable here', !(await ae.$('#afDialog #eaEmail')));
        await ae.fill('#afDialog #eaName', 'Pat T');
        await ae.fill('#afDialog #eaUrl', 'youtube.com/@pat');
        await ae.click('#afDialog [data-act="aff-save"]');
        await ae.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliates' && q._op === 'update' && q.patch?.display_name === 'Pat T'), null, { timeout: 5000 }).catch(() => {});
        R.ok('Edit on an affiliate saves their name and profile link to their record', await ae.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliates' && q._op === 'update'
          && q.patch?.display_name === 'Pat T' && q.patch?.profile_url === 'https://youtube.com/@pat' && !('contact_email' in q.patch))));
        await ae.close();
        // Settings > Emails (20261215210000): every email SILO sends, in the
        // company's own words, per program or for all of them.
        {
          const em = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_email_templates: [] }, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
          em.on('pageerror', (e) => errors.push(e.message));
          const asked = [];
          await em.route('**/functions/v1/affiliate-invite', (route) => {
            const b = JSON.parse(route.request().postData() || '{}'); asked.push(b);
            if (b.action === 'copy_defaults') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kinds: [
              { kind: 'signup_invite', name: 'Invite', required: true, tags: ['name', 'brand'], subject: "{brand}: you're invited", heading: 'Join', body: 'Hi {name}', cta: 'Join now' },
              { kind: 'earnings', name: 'You earned', required: false, tags: ['name', 'amount'], subject: '{brand}: you earned {amount}', heading: 'You earned {amount}', body: 'Hi {name}', cta: 'See my earnings' }] }) });
            if (b.action === 'copy_preview') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b.send ? { email: 'sent', to: 'me@brand.invalid', subject: 's' } : { subject: 'Preview subject', html: `<h1>${b.draft?.heading || 'SILO heading'}</h1>` }) });
            return route.fulfill({ status: 404, body: '{}' });
          });
          await closeDialog(em);
          await em.click('#tabs [data-tab="program"]');
          await em.waitForSelector('#emailsList [data-act="copy-edit"][data-k="earnings"]', { timeout: 8000 });
          R.ok('Settings lists every email SILO sends, with who wrote its words', /Invite[\s\S]*SILO[\s\S]*Always/.test(await text(em, '#emailsList')));
          await em.click('#emailsList [data-act="copy-edit"][data-k="earnings"]');
          await em.waitForSelector('#afDialog #cpHeading', { timeout: 5000 });
          R.eq(await em.inputValue('#afDialog #cpSubject'), '{brand}: you earned {amount}', 'the editor opens on SILO\'s words');
          await em.fill('#afDialog #cpHeading', 'Nice one {name}');
          await em.waitForFunction(() => /Nice one/.test(document.querySelector('#cpPreview')?.srcdoc || ''), null, { timeout: 5000 }).catch(() => {});
          R.ok('the preview shows the words being typed', /Nice one \{name\}/.test(await em.evaluate(() => document.querySelector('#cpPreview')?.srcdoc || '')));
          await em.click('#afDialog [data-act="copy-test"]');
          await em.waitForFunction(() => /Test sent to me@brand\.invalid/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
          R.ok('Send me a test goes to the manager\'s own login, with the draft on screen', asked.some((b) => b.action === 'copy_preview' && b.send === true && b.draft?.heading === 'Nice one {name}' && !('to' in b))
            && /Test sent to me@brand\.invalid/.test(await text(em, '#status')));
          await em.click('#afDialog [data-seg="cpOn"][data-v="0"]');
          await em.click('#afDialog [data-act="copy-save"]');
          await em.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_email_templates' && q._op === 'insert'), null, { timeout: 5000 }).catch(() => {});
          const saved = await em.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_email_templates' && x._op === 'insert').pop(); return q ? (Array.isArray(q.rows) ? q.rows[0] : q.rows) : null; });
          R.ok('Save writes this program\'s row: only the changed words, and the email off', !!saved && saved.program_id === PROG && saved.kind === 'earnings' && saved.heading === 'Nice one {name}'
            && saved.subject === null && saved.enabled === false);
          // All programs: the company-wide row (program_id null).
          await em.waitForSelector('#emailsList [data-act="copy-edit"][data-k="signup_invite"]', { timeout: 5000 });
          await em.click('#emailsList [data-act="copy-edit"][data-k="signup_invite"]');
          await em.waitForSelector('#afDialog #cpSubject', { timeout: 5000 });
          R.ok('an email the affiliate needs has no off switch', !(await em.$('#afDialog [data-seg="cpOn"]')));
          await em.click('#afDialog [data-seg="cpScope"][data-v="all"]');
          await em.waitForTimeout(200);
          await em.fill('#afDialog #cpSubject', '{name}, rep {brand}?');
          await em.click('#afDialog [data-act="copy-save"]');
          await em.waitForFunction(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_email_templates' && q._op === 'insert').length > 1, null, { timeout: 5000 }).catch(() => {});
          const all = await em.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_email_templates' && x._op === 'insert').pop(); return q ? (Array.isArray(q.rows) ? q.rows[0] : q.rows) : null; });
          R.ok('All programs writes the company-wide row, and an invite stays on', !!all && all.kind === 'signup_invite' && all.program_id === null && all.subject === '{name}, rep {brand}?' && all.enabled === true);
          await em.close();
        }
        // The Emails card's read landing mid-edit must not redraw Settings
        // under the person: the field being typed in was replaced, the cursor
        // fell out of it and the next keys went nowhere.
        {
          const ed = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_email_templates: [] }, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
          ed.on('pageerror', (e) => errors.push(e.message));
          let release; const held = new Promise((r) => { release = r; });
          await ed.route('**/functions/v1/affiliate-invite', async (route) => {
            const b = JSON.parse(route.request().postData() || '{}');
            if (b.action !== 'copy_defaults') return route.fulfill({ status: 404, body: '{}' });
            await held;
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ kinds: [{ kind: 'earnings', name: 'You earned', required: false, tags: [], subject: 's', heading: 'h', body: 'b', cta: 'c' }] }) });
          });
          await closeDialog(ed);
          await ed.click('#tabs [data-tab="program"]');
          await ed.waitForSelector('#pSlug', { timeout: 8000 });
          await ed.fill('#pSlug', 'held-edit');
          release();
          await ed.waitForSelector('#emailsList [data-act="copy-edit"]', { timeout: 5000 });
          // ...and keeps typing: the cursor is still in the field.
          await ed.keyboard.type('-2');
          await ed.evaluate(() => document.activeElement?.blur());
          await ed.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.slug === 'held-edit-2'), null, { timeout: 5000 }).catch(() => {});
          R.ok('the Emails card loading leaves the cursor where the person is typing, and the edit saves', await ed.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.slug === 'held-edit-2')));
          await ed.close();
        }
      }
      // A message write that fails after the person is archived is said,
      // and the card stays so the press can be repeated (review of #1657:
      // it used to say "out of the line" whatever the second write did).
      // Zero rows changed is how a refused update really answers.
      await ln.evaluate(() => {
        let once = true;
        window.__FIXTURE_UPDATE_RETURNS__ = (table, patch) => {
          if (once && table === 'affiliate_outreach_drafts' && patch?.state === 'declined') { once = false; return []; }
          return undefined;
        };
      });
      await ln.click('#outreachBody .af-lane [data-act="lane-not-fit"][data-id="L2"]');
      await ln.click('#outreachBody .af-lane [data-act="lane-not-fit"][data-id="L2"]');
      await ln.waitForFunction(() => /did not close/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 })
        .catch(async () => { throw new Error('Not a fit failure not said: ' + (await ln.evaluate(() => document.getElementById('status')?.textContent + ' | ' + JSON.stringify(window.__QUERIES__.filter((q) => q._op === 'update').map((q) => [q.table, q.patch]))))); });
      R.has(await ln.evaluate(() => document.getElementById('status')?.textContent || ''), 'Press Not a fit again', 'a half-done Not a fit says so, and how to finish it');
      R.ok('and the card is still there to press', !!(await ln.$('#outreachBody .af-lane [data-act="lane-not-fit"][data-id="L2"]')));
      // Not a fit closes the message and archives the person, so neither
      // comes back into the line. It is not the do-not-contact list.
      await ln.click('#outreachBody .af-lane [data-act="lane-not-fit"][data-id="L2"]');
      await ln.click('#outreachBody .af-lane [data-act="lane-not-fit"][data-id="L2"]');
      await ln.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'declined'), null, { timeout: 5000 });
      const nf = await ln.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'declined').pop());
      R.eq(nf.patch.outcome_note, 'not a fit', 'Not a fit closes the message with why');
      await ln.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'rejected'), null, { timeout: 5000 });
      R.ok('and archives the person rather than suppressing them', await ln.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'rejected'))
        && !(await ln.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_suppressions' && q._op === 'insert'))));
      // Nothing was taken away: the whole list, with every bulk action it had,
      // is the Queue view behind the ··· menu.
      await toQueue(ln);
      await ln.waitForSelector('#outreachBody [data-act="q-pick"][data-q="msgs"]', { timeout: 5000 });
      R.ok('the Queue keeps the ticks', true);
      await ln.click('#outreachBody [data-act="q-pick"][data-q="msgs"]');
      const q = await text(ln, '#outreachBody');
      R.has(q, 'Mark as sent', 'and every bulk action it had');
      R.has(q, 'Export as CSV', 'and the CSV');
      R.ok('with the channel chips that only make sense over a list', !!(await ln.$('#outreachBody [data-act="send-filter"]')));
      // The Queue's channel filter stays in the Queue: picking Email there
      // must not drop the DMs out of the line, which has no filter to undo it
      // (review of #1657). The fixture never applies writes, so Bea's DM is
      // still waiting here.
      await ln.click('#outreachBody [data-act="send-filter"][data-k="email"]');
      await commsChip(ln, 'lane');
      await ln.waitForFunction(() => !!document.querySelector('#outreachBody .af-lane'), null, { timeout: 5000 });
      R.has(await text(ln, '#outreachBody .af-lane'), 'of 2', 'filtering the Queue to Email leaves the DM in the line');
      await ln.close();
    }
    // ── SILO sends it from the person's own Gmail (2026-12-12) ───────────
    // The runner is asked which mailbox first; with one connected the card
    // says SILO sends and marks it, and one press sends and moves on.
    {
      const lnPr = (id, name, extra) => ({ id, company_entity_id: CO, program_id: PROG, display_name: name, platform: 'instagram', collected_at: now, evidence: {}, ...extra });
      // An AI app that may send outreach is connected too: a mailbox SILO can
      // send from still wins for a message no app has claimed (review of #1663).
      const sendTables = { ...ctTables,
        silo_api_grants: [{ id: 'g-ai', user_id: 'test-user', company_entity_id: CO, client_id: 'c-claude', scopes: ['outreach:send'], expires_at: '2099-01-01T00:00:00Z', revoked_at: null }],
        affiliate_prospects: [
          lnPr('p-ada', 'Ada Email', { handle: '@adaemail', contact_email: 'ada@creator.invalid', source: 'serp', status: 'approved' }),
          lnPr('p-bea', 'Bea Social', { handle: '@beasocial', profile_url: 'https://www.instagram.com/beasocial', contact_email: null, source: 'serp', status: 'approved' })],
        affiliate_outreach_drafts: [
          { id: 'L1', company_entity_id: CO, program_id: PROG, prospect_id: 'p-ada', state: 'approved', channel: 'email', recipient_email: 'ada@creator.invalid', subject: 'Partner with us?', body: 'Hi Ada, join here: {signup_link}', created_at: '2026-12-01T00:00:00Z' },
          { id: 'L2', company_entity_id: CO, program_id: PROG, prospect_id: 'p-bea', state: 'approved', channel: 'dm', recipient_email: null, recipient_handle: '@beasocial', subject: 'Hi', body: 'Hey Bea, join here: {signup_link}', created_at: '2026-12-02T00:00:00Z' }] };
      const CARD = '00000000-0000-4000-8000-0000000000a1';
      // Without the AI app, for the cases where the copy path must show: with
      // one that may send, an unclaimed email is the app's to send.
      const noAiTables = { ...sendTables, silo_api_grants: [] };
      const openWith = async (answers, tbl = sendTables, more = {}, path = '/v2/affiliates/index.html') => {
        const pg = await suite.open(path, tbl, { ready, rpc: ctRpc,
          edge: { ...more, 'silo-action-run': answers, 'affiliate-invite': { status: 200, body: { signup_url: 'https://get-silo.invalid/join?t=x', expires_at: '2026-12-31T00:00:00Z' } } } });
        pg.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(pg);
        await openPlace(pg, 'comms');
        await pg.waitForFunction(() => !!document.querySelector('#outreachBody .af-lane'), null, { timeout: 5000 });
        await pg.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'silo-action-run'), null, { timeout: 5000 });
        await pg.waitForTimeout(200);
        return pg;
      };
      const runs = (pg) => pg.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run').map((c) => c.body));
      const SENDER = { status: 200, body: { ok: true, via: 'Gmail', connection_id: 'conn-g', choices: null, blocked: null, senders: [{ connection_id: 'conn-g', label: 'Gmail' }] } };
      const DRAFTED = { status: 200, body: { ok: true, action: { id: CARD, capability: 'send_affiliate_outreach', via: 'Gmail' } } };

      const sd = await openWith([SENDER, DRAFTED, { status: 200, body: { ok: true, status: 'done', action_id: CARD, evidence: 'msg-1', via: 'Gmail' } }]);
      R.eq((await runs(sd))[0], { mode: 'outreach_sender' }, 'Studio asks which mailbox SILO would send from');
      const chips = await sd.$$eval('#outreachBody .af-lane .af-chain i', (n) => n.map((e) => `${e.className}|${e.textContent}`));
      R.ok('the card says SILO sends it from Gmail', chips.some((w) => /is-auto/.test(w) && /SILO sends it from Gmail/.test(w)));
      R.ok('and that SILO marks it sent', chips.some((w) => /is-auto/.test(w) && /marks it sent/.test(w)));
      R.ok('with no step left for the person', !chips.some((w) => /is-you/.test(w)));
      R.ok('one button, Send and next', (await text(sd, '#outreachBody .af-lane .bcn-btn--primary')).includes('Send and next'));
      R.ok('and no copy button beside it', !(await sd.$('#outreachBody .af-lane [data-act="draft-copy-send"]')));
      // The mailbox strip (Blake 2026-12-13: "I'm signed in and connected I
      // should be able to tell").
      const strip = await text(sd, '#outreachBody #mailStrip');
      R.has(strip, 'Sending from Gmail', 'the strip says which mailbox SILO sends from');
      R.has(strip, 'Connected', 'and that it is connected');
      R.ok('with Change, which opens the connectors', !!(await sd.$('#outreachBody #mailStrip a[href="../silo-chat.html?tools=1"]')));
      await sd.click('#outreachBody .af-lane [data-act="lane-send"][data-id="L1"]');
      await sd.waitForFunction(() => /Bea Social/.test(document.querySelector('#outreachBody .af-lane')?.textContent || ''), null, { timeout: 5000 });
      const asked = await runs(sd);
      R.eq({ mode: asked[1].mode, capability: asked[1].capability, target: asked[1].target, inputs: asked[1].inputs },
        { mode: 'draft', capability: 'send_affiliate_outreach', target: 'L1', inputs: { connection_id: 'conn-g' } }, 'the press raises the send card for that message, from that exact mailbox');
      R.eq(asked[2], { action_id: CARD }, 'and runs exactly that card');
      R.ok('SILO mints the link, not the page', !(await sd.evaluate(() => window.__EDGE_CALLS__.some((c) => c.name === 'affiliate-invite'))));
      R.ok('and the page marks nothing itself: the send does', !(await sd.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'))));
      R.has(await text(sd, '#outreachBody .af-lane-sent'), 'sent from Gmail', 'the send is one line naming the mailbox');
      R.ok('with no Undo, because an email cannot be called back', !(await sd.$('#outreachBody .af-lane-sent [data-act="draft-sent-undo"]')));
      R.has(await text(sd, '#status'), 'Sent from Gmail to ada@creator.invalid', 'and the status says where it went');
      // The Queue shows the same send for its minute, also without an Undo
      // that could only fail (review of #1663).
      await toQueue(sd);
      await sd.waitForFunction(() => /Sent just now/.test(document.getElementById('outreachBody')?.textContent || ''), null, { timeout: 5000 });
      R.ok('the Queue offers no Undo for an email SILO sent', !(await sd.$('#outreachBody [data-act="draft-sent-undo"][data-id="L1"]')));
      await sd.close();

      // A refused send says why, leaves the person in front of you, and
      // claims nothing.
      const rf = await openWith([SENDER, DRAFTED, { status: 422, body: { ok: false, status: 'failed', message: 'Nothing was sent: their address is on the do-not-contact list.' } }]);
      await rf.click('#outreachBody .af-lane [data-act="lane-send"][data-id="L1"]');
      await rf.waitForFunction(() => /do-not-contact/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(rf, '#outreachBody .af-lane'), 'Ada Email', 'a refused send keeps the same person in front of you');
      R.ok('and claims no send', !(await rf.$('#outreachBody .af-lane-sent')));
      await rf.close();

      // No mailbox: the copy path stays, and the strip connects one right
      // here, returning to Studio.
      const NONE = { status: 200, body: { ok: true, via: null, choices: null, blocked: 'no connected system can send email',
        connect: [{ slug: 'mailco', name: 'MailCo', ready: true }, { slug: 'appless', name: 'AppLess', ready: false }] } };
      await suite.context.route('https://vendor.invalid/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>vendor sign-in</p>' }));
      const nm = await openWith([NONE], noAiTables, { 'mcp-oauth-start': { status: 200, body: { url: 'https://vendor.invalid/authorize?x=1' } } });
      R.ok('with no mailbox the card still copies', !!(await nm.$('#outreachBody .af-lane .bcn-btn--primary[data-act="draft-copy-send"]')));
      const ns = await text(nm, '#outreachBody #mailStrip');
      R.has(ns, 'Not connected', 'the strip says no mailbox is connected');
      R.ok('a vendor SILO can sign in to is a Connect button', !!(await nm.$('#outreachBody #mailStrip [data-act="mail-connect"][data-slug="mailco"]')));
      R.ok('one without a saved application opens the connectors', !!(await nm.$('#outreachBody #mailStrip a[href="../silo-chat.html?tools=1"]')) && /Connect AppLess/.test(ns));
      await nm.click('#outreachBody #mailStrip [data-act="mail-connect"][data-slug="mailco"]');
      await nm.waitForURL(/vendor\.invalid/, { timeout: 5000 });
      await nm.close();
      // What the press asked for is read from a fresh page, because the one
      // above has navigated to the vendor.
      const nm2 = await openWith([NONE], noAiTables, { 'mcp-oauth-start': { status: 409, body: { error: 'That vendor said no.' } } });
      await nm2.click('#outreachBody #mailStrip [data-act="mail-connect"][data-slug="mailco"]');
      await nm2.waitForFunction(() => /vendor said no/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const ask = await nm2.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'mcp-oauth-start').map((c) => c.body));
      R.eq(ask, [{ slug: 'mailco', from: 'affiliates' }], 'Connect starts that vendor\'s sign-in, returning to Studio');
      await nm2.close();

      // Signed out at the vendor: the strip says so, Sign in goes back to the
      // same connection, and the card copies rather than offer a send that fails.
      const ra = await openWith([{ status: 200, body: { ok: true, via: null, lapsed: [{ connection_id: 'conn-1', label: 'Gmail' }], connect: [] } }], noAiTables,
        { 'mcp-oauth-start': { status: 409, body: { error: 'Not now.' } } });
      R.has(await text(ra, '#outreachBody #mailStrip'), 'Sign in again', 'a lapsed sign-in says Sign in again');
      R.ok('and the card does not offer a send that would fail', !(await ra.$('#outreachBody .af-lane [data-act="lane-send"]')) && !!(await ra.$('#outreachBody .af-lane [data-act="draft-copy-send"]')));
      await ra.click('#outreachBody #mailStrip [data-act="mail-connect"]');
      await ra.waitForFunction(() => (window.__EDGE_CALLS__ || []).some((c) => c.name === 'mcp-oauth-start'), null, { timeout: 5000 });
      R.eq(await ra.evaluate(() => window.__EDGE_CALLS__.find((c) => c.name === 'mcp-oauth-start').body), { connection_id: 'conn-1', from: 'affiliates' }, 'Sign in reconnects that same connection');
      await ra.close();

      // One mailbox fine and one signed out (review of #1668): send from the
      // fine one only, and offer Sign in for the other.
      const mx = await openWith([{ status: 200, body: { ok: true, via: 'Work mail', connection_id: 'conn-2', senders: [{ connection_id: 'conn-2', label: 'Work mail' }], lapsed: [{ connection_id: 'conn-1', label: 'Gmail' }], connect: [] } }], noAiTables);
      const mxs = await text(mx, '#outreachBody #mailStrip');
      R.ok('the strip shows the connected mailbox and the signed-out one', /Sending from Work mail/.test(mxs) && /Connected/.test(mxs) && /Gmail/.test(mxs) && /Sign in again/.test(mxs));
      R.eq(await mx.$$eval('#outreachBody .af-lane [data-act="lane-send"]', (n) => n.map((e) => e.dataset.via)), ['Work mail'], 'and the card sends only from the one that works');
      R.ok('with Sign in for the other', !!(await mx.$('#outreachBody #mailStrip [data-act="mail-connect"][data-conn="conn-1"]')));
      await mx.close();
      // The same label twice, one signed out (review of #1668, cycle 2): the
      // press names the healthy one by id, never the label.
      const tw = await openWith([{ status: 200, body: { ok: true, via: 'Gmail', connection_id: 'own-g', senders: [{ connection_id: 'own-g', label: 'Gmail' }], lapsed: [{ connection_id: 'shared-g', label: 'Gmail' }], connect: [] } }], noAiTables);
      R.eq(await tw.$$eval('#outreachBody .af-lane [data-act="lane-send"]', (n) => n.map((e) => e.dataset.conn)), ['own-g'], 'two mailboxes called Gmail: Send names the healthy one by id');
      await tw.close();

      // Back from the vendor: Studio opens on Outreach, says so, and drops
      // the parameter.
      const back = await suite.open('/v2/affiliates/index.html?mcp_connected=conn-1', noAiTables, { ready: () => !!document.querySelector('#outreachBody .af-lane'), rpc: ctRpc,
        edge: { 'silo-action-run': [SENDER] } });
      back.on('pageerror', (e) => errors.push(e.message));
      await back.waitForFunction(() => !!document.querySelector('#outreachBody .af-lane'), null, { timeout: 5000 });
      R.has(await text(back, '#status'), 'Connected', 'coming back from a sign-in says it connected');
      R.ok('and lands on Outreach with the parameter gone', !/mcp_connected/.test(await back.evaluate(() => location.search)));
      await back.close();

      // Actions switched off for the workspace: no strip, no door to nowhere.
      const off = await openWith([{ status: 403, body: { error: 'Ask SILO actions are not enabled for this workspace.', code: 'actions_disabled' } }], noAiTables);
      R.ok('actions off: the copy path, and no mailbox strip', !!(await off.$('#outreachBody .af-lane [data-act="draft-copy-send"]')) && !(await off.$('#outreachBody #mailStrip')));
      await off.close();

      // Two mailboxes: one button each, and the one pressed is the one asked.
      const two = await openWith([{ status: 200, body: { ok: true, via: null, choices: ['Gmail', 'Work mail'], senders: [{ connection_id: 'conn-a', label: 'Gmail' }, { connection_id: 'conn-b', label: 'Work mail' }] } }, DRAFTED, { status: 200, body: { ok: true, status: 'done', action_id: CARD, evidence: 'm', via: 'Work mail' } }]);
      R.eq(await two.$$eval('#outreachBody .af-lane [data-act="lane-send"]', (n) => n.map((e) => e.textContent.trim())), ['Send from Gmail ›', 'Send from Work mail ›'], 'two mailboxes, one button each');
      await two.click('#outreachBody .af-lane [data-act="lane-send"][data-via="Work mail"]');
      await two.waitForFunction(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run').length >= 3, null, { timeout: 5000 });
      R.eq((await runs(two))[1].inputs, { connection_id: 'conn-b' }, 'the card is raised for the mailbox pressed');
      await two.close();
    }
    // Money: drafts wait in a queue; Approve selected approves the ticked ones.
    await closeDialog(ct);
    await ct.click('#tabs [data-tab="payouts"]');
    // Drafts wait in the In flight slice of the one payout list, where the
    // ticks are.
    await ct.click('#moneyPayouts [data-act="money-view"][data-k="inflight"]');
    await ct.waitForFunction(() => !!document.querySelector('#payoutsBody [data-act="q-all"][data-q="payouts"]'), null, { timeout: 5000 });
    await ct.click('#payoutsBody [data-act="q-pick"][data-q="payouts"][data-id="po2"]');
    await ct.click('#payoutsBody [data-act="q-payout-ok"]');
    await ct.click('#payoutsBody [data-act="q-payout-ok"]');
    await ct.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_approve_payout'), null, { timeout: 5000 });
    R.eq(await ct.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_approve_payout').map((q) => q.args.p_payout)), ['po2'], 'only the ticked payout is approved');
    await ct.close();
    ran.push(6); }
    if (part === 7) {
    // A manager who cannot approve payouts may approve content, never pay its bonus.
    const ctNoMoney = await suite.open('/v2/affiliates/index.html', ctTables, { ready, rpc: { ...ctRpc, can_approve_affiliate_commissions: false } });
    ctNoMoney.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ctNoMoney);
    await ctNoMoney.click('#tabs [data-tab="share"]');
    await ctNoMoney.waitForFunction(() => !!document.querySelector('#shareBody [data-act="q-all"][data-q="content"]'), null, { timeout: 5000 });
    await ctNoMoney.click('#shareBody [data-act="q-all"][data-q="content"]');
    R.ok('without payout approval there is no Use (with bonus) button', !(await ctNoMoney.$('#shareBody [data-act="q-content-use"]')) && !!(await ctNoMoney.$('#shareBody [data-act="q-content-ok"]')));
    await ctNoMoney.close();
    // An export the browser claimed but never delivered -- the tab closed
    // between the claim and the download -- is finished from Records. Without
    // it the messages sit marked exported with nobody holding the file, and
    // the queue cannot reach them again (review of #1357).
    const stuckTables = { ...ctTables,
      affiliate_outreach_batches: [{ id: 'b9', company_entity_id: CO, program_id: PROG, channel: 'email', row_count: 0, fingerprint: null, exported_at: now, created_at: now }],
      affiliate_outreach_drafts: [{ id: 'd9', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'exported', channel: 'email', recipient_email: 'stuck@creator.invalid', subject: 'Hi', body: 'Join: {signup_link}', batch_id: 'b9', exported_at: now, created_at: now }] };
    const st = await suite.open('/v2/affiliates/index.html', stuckTables, { ready, rpc: ctRpc,
      edge: { 'affiliate-invite': { status: 200, body: { signup_url: 'https://get-silo.invalid/join?t=again', expires_at: now } } } });
    st.on('pageerror', (e) => errors.push(e.message));
    await st.evaluate(() => { if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', { configurable: true, value: { digest: async () => new Uint8Array(32).buffer } }); });
    await st.evaluate(() => { window.__files = []; window.__names = []; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__names.push(this.download); return click.call(this); }; const orig = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.__files.push(t)); return orig.call(URL, b); }; });
    await openRecords(st);
    await recTab(st, 'messages');
    R.has(await text(st, '#recordsBody'), 'Not downloaded', 'a claimed batch that was never delivered says so');
    await st.click('#recordsBody [data-act="batch-finish"][data-id="b9"]');
    // __names is pushed synchronously by the click; __files only once
    // Blob.text() resolves, so waiting on the name alone read the file list
    // while it was still empty (flaked on 2026-12-01). Wait for the CONTENT.
    await st.waitForFunction(() => (window.__names || []).some((n) => /^outreach-.*\.csv$/.test(n))
      && (window.__files || []).length > 0, null, { timeout: 5000 });
    const back = await st.evaluate(() => window.__files.join('\n'));
    R.has(back, 'stuck@creator.invalid', 'and its messages come back in a file');
    R.has(back, 'https://get-silo.invalid/join?t=again', 'with a working personal link');
    const stamped = await st.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_batches' && q._op === 'update').pop());
    R.eq([stamped?.patch?.row_count, !!stamped?.patch?.fingerprint], [1, true], 'the batch is stamped with what the file holds, so it stops offering the download');
    await st.close();
    // A post the server will not act on is not offered the action. The server
    // (affiliate_content_decide) skips 'use' and 'decline' on a declined post
    // and anything at all on a paid one, and allows only 'approve' to bring a
    // declined post back; the dialog used to offer the opposite of all three.
    const ctStates = { ...ctTables,
      affiliate_content_submissions: [
        { id: 'cn1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: 'https://www.instagram.com/p/no/', caption: 'Turned down', state: 'declined', submitted_at: now },
        { id: 'cp1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, kind: 'link', link_url: 'https://www.instagram.com/p/paid/', caption: 'Already paid', state: 'used', bonus_cents: 2500, currency: 'USD', submitted_at: now }] };
    const ctSt = await suite.open('/v2/affiliates/index.html', ctStates, { ready, rpc: ctRpc });
    ctSt.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(ctSt);
    await ctSt.click('#tabs [data-tab="share"]');
    // With nothing new waiting, Share opens on what is shared; the posts are
    // under "From affiliates".
    await ctSt.waitForFunction(() => !!document.querySelector('#shareBody [data-act="share-tab"][data-k="content"]'), null, { timeout: 5000 });
    await ctSt.click('#shareBody [data-act="share-tab"][data-k="content"]');
    await ctSt.waitForFunction(() => !!document.querySelector('#shareBody .af-ctile-media'), null, { timeout: 5000 });
    const chip = async (k) => { await ctSt.click(`#shareBody [data-act="content-filter"][data-f="${k}"]`); await ctSt.waitForFunction((f) => document.querySelector(`#shareBody [data-act="content-filter"][data-f="${f}"]`)?.classList.contains('af-filter-chip--on'), k, { timeout: 5000 }); };
    await chip('no');
    // The bulk actions appear once something is ticked.
    await ctSt.click('#shareBody [data-act="q-all"][data-q="content"]');
    await ctSt.waitForFunction(() => !!document.querySelector('#shareBody [data-act="q-content-ok"], #shareBody [data-act="q-content-use"], #shareBody [data-act="q-content-no"]'), null, { timeout: 5000 });
    const noActs = await ctSt.evaluate(() => ['q-content-use', 'q-content-ok', 'q-content-no'].filter((a) => !!document.querySelector(`#shareBody [data-act="${a}"]`)));
    R.eq(noActs, ['q-content-ok'], 'on a list of turned-down posts the only bulk action is the one the server allows');
    await ctSt.click('#shareBody [data-act="q-all"][data-q="content"]');
    await ctSt.click('#shareBody .af-ctile-media');
    await ctSt.waitForFunction(() => document.getElementById('afDialog')?.open && /Turned down/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
    const declinedActs = await ctSt.evaluate(() => ['approve', 'use', 'decline'].filter((k) => !!document.querySelector(`#afDialogBody [data-act="content-decide"][data-k="${k}"]`)));
    R.eq(declinedActs, ['approve'], 'a turned-down post is offered only Keep after all');
    await closeDialog(ctSt);
    await chip('paid');
    await ctSt.click('#shareBody .af-ctile-media');
    await ctSt.waitForFunction(() => document.getElementById('afDialog')?.open && /Already paid/.test(document.getElementById('afDialogBody')?.textContent || ''), null, { timeout: 5000 });
    const paidActs = await ctSt.evaluate(() => ['approve', 'use', 'decline'].filter((k) => !!document.querySelector(`#afDialogBody [data-act="content-decide"][data-k="${k}"]`)));
    R.eq(paidActs, [], 'and a paid post is final: no decision is offered on it');
    await ctSt.close();

    // ── All programs: one lens over everyone the company manages ──────────
    // The same person (same email) in two programs is one card with a row per
    // program; Home sums both programs; other tabs ask which program.
    const PROGB = '66666666-6666-4666-8666-666666666666';
    const AFFB = '77777777-7777-4777-8777-777777777777';
    const allTables = { ...tables,
      affiliate_programs: [...tables.affiliate_programs, { ...tables.affiliate_programs[0], id: PROGB, name: 'Wholesale', slug: 'wholesale', commission_percent: 15 }],
      affiliates: [...tables.affiliates, { ...tables.affiliates[0], id: AFFB, program_id: PROGB, contact_email: 'PAT@creator.invalid', from_prospect_id: null }],
      affiliate_codes: [...tables.affiliate_codes, { id: 'cB', company_entity_id: CO, program_id: PROGB, affiliate_id: AFFB, code: 'PAT15', starts_on: '2026-10-01', ends_on: null, status: 'active' }],
      affiliate_performance_v: [...tables.affiliate_performance_v, { ...tables.affiliate_performance_v[0], program_id: PROGB, affiliate_id: AFFB, attributed_orders: 2, gross_subtotal_cents: 10000 }],
      affiliate_balances_v: [...tables.affiliate_balances_v, { ...tables.affiliate_balances_v[0], program_id: PROGB, affiliate_id: AFFB, earned_cents: 1500, unclaimed_cents: 1500 }] };
    const all = await suite.open('/v2/affiliates/index.html', allTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
    all.on('pageerror', (e) => errors.push(e.message));
    // The header says which program the page shows, and opens on All
    // (Blake 2026-12-15: the hierarchy was hard to follow without it).
    R.ok('the header Program switcher shows, on All programs', await all.evaluate(() => { const el = document.getElementById('programSel'); return !!el?.offsetParent && el.value === '*'; }));
    R.ok('and none on People', await all.evaluate(() => document.getElementById('progPick')?.hidden === true));
    await toProgram(all);
    // Program, People, Money and Records are the company's (Blake
    // 2026-11-25); only Outreach, Share and Setup pick a program.
    R.ok('the Program tab has no program picker', await all.evaluate(() => document.getElementById('progPick')?.hidden === true));
    await all.waitForFunction(() => /By program/.test(document.getElementById('overviewBody')?.textContent || ''), null, { timeout: 5000 });
    const allHome = await text(all, '#overviewBody');
    R.has(allHome, 'Wholesale', 'the Program tab lists every program');
    R.has(allHome, '$150.00', 'and sums sales across programs');
    R.has(allHome, '$20.00', 'and sums what is owed across programs');
    await closeDialog(all);

    {
      const testTables = { ...allTables,
        affiliate_programs: allTables.affiliate_programs.map((p) => p.id === PROGB
          ? { ...p, name: 'Synthetic test history', status: 'closed', reporting_test_only: true } : p),
      };
      const hist = await suite.open('/v2/affiliates/index.html', testTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      hist.on('pageerror', (e) => errors.push(e.message));
      await toProgram(hist);
      const scopeButton = '#overviewBody [data-act="report-test-history"]';
      await hist.waitForSelector(scopeButton);
      R.not(await text(hist, '#overviewBody'), 'Synthetic test history', 'default Studio report omits the marked test program');
      R.has(await text(hist, '#overviewBody'), '$5.00', 'default Studio report preserves the live unpaid balance');
      await hist.click(scopeButton);
      R.has(await text(hist, '#overviewBody'), 'Synthetic test history', 'explicit test history includes the closed test program');
      R.has(await text(hist, '#overviewBody'), 'Totals include test activity', 'included test totals are labeled');
      await hist.click(scopeButton);
      R.not(await text(hist, '#overviewBody'), 'Synthetic test history', 'test history can be tucked away again');
      await hist.close();
    }

    // A program in another currency is never left out of a company figure:
    // money is listed per currency, counts are the company's (review cycle 1).
    {
      const PROGC = '88888888-8888-4888-8888-888888888888';
      const AFFC = '99999999-9999-4999-8999-999999999999';
      const mixTables = { ...allTables,
        affiliate_programs: [...allTables.affiliate_programs, { ...allTables.affiliate_programs[0], id: PROGC, name: 'Europe', slug: 'europe', currency: 'EUR' }],
        affiliates: [...allTables.affiliates, { ...allTables.affiliates[0], id: AFFC, program_id: PROGC, display_name: 'Eva Euro', contact_email: 'eva@creator.invalid', from_prospect_id: null }],
        affiliate_attributions: [...allTables.affiliate_attributions,
          { id: 'aE', company_entity_id: CO, program_id: PROGC, affiliate_id: AFFC, order_id: '2001', order_number: '#2001', order_day: DAY_EUR, order_currency: 'EUR', codes_on_order: 1, matched_code: 'EVA10', basis: 'single_affiliate_code', gross_subtotal_cents: 4000, refunded_subtotal_cents: 0, commissionable_cents: 4000 }],
        affiliate_balances_v: [...allTables.affiliate_balances_v,
          { company_entity_id: CO, program_id: PROGC, affiliate_id: AFFC, currency: 'EUR', earned_cents: 600, refund_adjustment_cents: null, claimed_cents: 0, paid_cents: 0, unclaimed_cents: 600 }] };
      const mix = await suite.open('/v2/affiliates/index.html', mixTables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      mix.on('pageerror', (e) => errors.push(e.message));
      await toProgram(mix);
      await mix.waitForFunction(() => /By program/.test(document.getElementById('overviewBody')?.textContent || ''), null, { timeout: 5000 });
      const mixHome = await text(mix, '#overviewBody');
      R.ok('sales are listed in each currency, never summed across them', /\$50[\s\S]{0,12}€40/.test(mixHome));
      R.ok('and so is what is unpaid', mixHome.includes('$5.00') && mixHome.includes('€6.00'));
      R.has(mixHome, 'Europe', 'the other-currency program is in the By-program table');
      R.not(mixHome, 'All programs', 'with two currencies there is no single total line');
      await closeDialog(mix);
      await mix.close();
    }
    await all.click('#tabs [data-tab="people"]');
    await all.waitForFunction(() => !!document.querySelector('#affiliatesBody .af-allprog'), null, { timeout: 5000 });
    await toTiles(all, '#affiliatesBody');
    R.eq(await all.evaluate(() => document.querySelectorAll('#affiliatesBody .af-item--catalog').length), 1, 'one person in two programs is one card');
    const allPpl = await text(all, '#affiliatesBody');
    R.ok('with a row for each program and its code', allPpl.includes('PAT10') && allPpl.includes('PAT15') && allPpl.includes('Creators') && allPpl.includes('Wholesale'));
    await closeDialog(all);
    await all.click('#tabs [data-tab="payouts"]');
    await all.waitForFunction(() => !!document.querySelector('#moneyPayouts table.bcn-table tbody tr'), null, { timeout: 5000 });
    const allMoney = await text(all, '#payoutsBody');
    R.ok('Money is every program at once, with no picker', !/Pick a program/.test(allMoney) && await all.evaluate(() => document.getElementById('progPick')?.hidden === true));
    R.ok('and names the program of each balance', allMoney.includes('Creators') && allMoney.includes('Wholesale'));
    await openRecords(all);
    R.ok('Records has no program picker either', await all.evaluate(() => document.getElementById('progPick')?.hidden === true));
    for (const t of ['share', 'comms']) {
      await all.click(`#tabs [data-tab="${t}"]`);
      R.ok(`${t} has no program picker: it is every program at once`, await all.evaluate(() => document.getElementById('progPick')?.hidden === true));
    }
    await all.click('#tabs [data-tab="program"]');
    await all.waitForSelector('#progPick:not([hidden]) [data-act="pick-prog"]', { timeout: 5000 });
    R.ok('Settings picks its program inside the tab, without All programs', !(await all.$('#progPick [data-act="pick-prog"][data-id="*"]')));
    await all.close();
    // One program only: no All programs option.
    const one = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true } });
    await toProgram(one);
    R.ok('with one program there is nothing to pick', await one.evaluate(() => document.getElementById('progPick')?.hidden === true));
    await one.close();

    // ── One search box on every tab (Blake 2026-11-24) ─────────────────────
    // It filters the tab in place, and says what matches on the other tabs.
    {
      const fq = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      fq.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(fq);
      const typeFind = async (q) => { await fq.fill('#studioQ', q); await fq.waitForTimeout(400); };
      R.ok('the search box is at the top of the page', await fq.evaluate(() => !!document.querySelector('.bcn-header #studioQ')?.offsetParent));
      await toDiscovery(fq);
      await typeFind('samruns');
      const disc = await text(fq, '#prospectsBody');
      R.ok('typing filters the list on the tab you are on', disc.includes('Sam Runs') && !disc.includes('Never Bought'));
      await typeFind('reach out');
      R.ok('a button label is not a match', !(await text(fq, '#prospectsBody')).includes('Sam Runs'));
      await fq.click('#tabs [data-tab="share"]');
      await typeFind('pat trails');
      R.ok('other tabs with matches are offered as jump links', !!(await fq.$('#studioHits:not([hidden]) [data-act="go-tab"][data-t="people"]')));
      await typeFind('creators');
      R.ok('and a program whose name matches', !!(await fq.$('#studioHits [data-act="pick-program"]')));
      await typeFind('pat trails');
      await fq.click('#studioHits [data-act="go-tab"][data-t="people"]');
      await fq.waitForFunction(() => document.querySelector('#tabs .bcn-tab--active')?.dataset.tab === 'people', null, { timeout: 5000 });
      await toClassic(fq, 'affiliates');
      R.ok('the jump keeps the search and lands on the match', (await text(fq, '#affiliatesBody')).includes('Pat Trails') && (await fq.inputValue('#studioQ')) === 'pat trails');
      await toClassic(fq, 'discovery');
      R.ok('and filters that tab too', !(await text(fq, '#prospectsBody')).includes('Sam Runs'));
      await fq.focus('#studioQ');
      await fq.keyboard.press('Escape');
      await fq.waitForFunction(() => /Sam Runs/.test(document.getElementById('prospectsBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('Escape clears it and the whole list is back', (await fq.inputValue('#studioQ')) === '' && (await text(fq, '#prospectsBody')).includes('Sam Runs'));
      await fq.close();
    }

    // ── Discovery: sortable headers and one filter row (Blake 2026-11-25) ──
    {
      const pr = (id, name, platform, followers, email) => ({ id, company_entity_id: CO, program_id: PROG, display_name: name, platform, handle: `@${id}`, profile_url: `https://${platform}.com/@${id}`, contact_email: email, source: 'research', status: 'new', collected_at: now, evidence: { followers } });
      const st = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_prospects: [
        pr('sa', 'Ava Small', 'tiktok', 800, null), pr('sb', 'Bo Big', 'youtube', 250000, 'bo@x.invalid'), pr('sc', 'Cy Mid', 'tiktok', 20000, 'cy@x.invalid')] },
      { ready, rpc: { can_manage_affiliate_programs: true } });
      st.on('pageerror', (e) => errors.push(e.message));
      const prevView = await st.evaluate(() => localStorage.getItem('silo.affiliates.view'));
      await st.evaluate(() => localStorage.setItem('silo.affiliates.view', 'list'));
      await st.reload();
      await st.waitForFunction(() => !!document.querySelector('#tabs [data-tab="people"]'), null, { timeout: 5000 });
      await closeDialog(st);
      await toDiscovery(st);
      const names = () => st.evaluate(() => [...document.querySelectorAll('#prospectsBody table.bcn-table tbody tr')].map((tr) => (tr.textContent.match(/Ava Small|Bo Big|Cy Mid/) || [''])[0]));
      await st.click('#prospectsBody [data-act="d-sort"][data-k="followers"]');
      R.eq(await names(), ['Bo Big', 'Cy Mid', 'Ava Small'], 'a header sorts: Followers, biggest first');
      await st.click('#prospectsBody [data-act="d-sort"][data-k="followers"]');
      R.eq(await names(), ['Ava Small', 'Cy Mid', 'Bo Big'], 'and a second press flips it');
      // The Signal cell shows an "email" chip, not the address, so the
      // address has to stay in the row's text for the search box.
      await st.fill('#studioQ', 'bo@x.invalid');
      await st.waitForTimeout(400);
      R.eq(await names(), ['Bo Big'], 'searching an address still finds the row in list view');
      await st.fill('#studioQ', '');
      await st.waitForTimeout(400);
      // Filters live in a panel the Filter button opens (2026-11-25).
      await st.click('#prospectsBody [data-act="d-filter-open"]');
      await st.waitForSelector('#prospectsBody [data-act="d-filter"][data-key="email"]', { timeout: 5000 });
      await st.click('#prospectsBody [data-act="d-filter"][data-key="email"][data-v="true"]');
      R.eq((await names()).sort(), ['Bo Big', 'Cy Mid'], 'Has email keeps only creators with an email');
      await st.click('#prospectsBody [data-act="d-filter"][data-key="plat"][data-v="tiktok"]');
      R.eq(await names(), ['Cy Mid'], 'and a platform narrows it further');
      R.has(await text(st, '#prospectsBody .af-ctl'), 'Found 1', 'the status chips count what the filters leave');
      await st.click('#prospectsBody [data-act="d-filter-clear"]');
      await st.click('#prospectsBody [data-act="d-filter"][data-key="minF"][data-v="10000"]');
      R.eq((await names()).sort(), ['Bo Big', 'Cy Mid'], 'a follower floor drops smaller creators');
      // The search strip says how many are on this tab, and × clears it.
      await st.fill('#studioQ', 'cy'); await st.waitForTimeout(400);
      R.has(await text(st, '#studioHits'), 'This tab · 1', 'the search says how many match on this tab');
      if (process.env.FIND_SHOT) { await st.setViewportSize({ width: 1280, height: 900 }); await st.screenshot({ path: process.env.FIND_SHOT }); }
      R.ok('a clear button shows while there is a search', await st.evaluate(() => !document.getElementById('studioQx').hidden));
      await st.click('#studioQx');
      R.ok('and clears it', (await st.inputValue('#studioQ')) === '' && await st.evaluate(() => document.getElementById('studioHits').hidden));
      await st.evaluate((v) => { if (v === null) localStorage.removeItem('silo.affiliates.view'); else localStorage.setItem('silo.affiliates.view', v); }, prevView);
      await st.close();
    }

    // ── Share: compact, list view, ten most recent ─────────────────────────
    const feed12 = Array.from({ length: 12 }, (_, i) => ({ id: 'fx' + i, company_entity_id: CO, program_id: PROG, kind: 'product', source_id: 'p' + i, title: 'Shared ' + i, image_url: null, product_path: '/products/p' + i, shared_at: new Date(Date.now() - i * 60000).toISOString() }));
    const shp = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_feed_items: feed12 }, { ready, rpc: { can_manage_affiliate_programs: true } });
    shp.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(shp);
    await shp.click('#tabs [data-tab="share"]');
    await shp.waitForFunction(() => /Shared 0/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
    R.eq(await shp.evaluate(() => document.querySelectorAll('#shareBody .af-srow').length), 10, 'Share shows the ten most recent by default');
    R.ok('the newest first, the oldest held back', (await text(shp, '#shareBody')).includes('Shared 0') && !(await text(shp, '#shareBody')).includes('Shared 11'));
    await shp.click('#shareBody [data-act="share-all"]');
    await shp.waitForFunction(() => document.querySelectorAll('#shareBody .af-srow').length === 12, null, { timeout: 5000 });
    R.ok('Show all shows the rest, and the button goes', !(await shp.$('#shareBody [data-act="share-all"]')));
    R.ok('no big picture cards: every item is a row with a small square', await shp.evaluate(() => [...document.querySelectorAll('#shareBody .af-srow-img')].every((i) => i.getBoundingClientRect().width <= 48)));
    await shp.close();
    // A person fills in what search did not find; a waiting DM becomes an email.
    const edit = await suite.open('/v2/affiliates/index.html', ctTables, { ready, rpc: ctRpc });
    edit.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(edit);
    await openProspectMore(edit, 'p1');
    await edit.click('[data-act="prospect-edit"][data-id="p1"]');
    await edit.waitForSelector('#epEmail', { timeout: 5000 });
    await edit.fill('#epEmail', 'Sam@Runs.Example');
    await edit.click('#afDialogBody [data-act="prospect-save"]');
    await edit.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'), null, { timeout: 5000 });
    const pe = await edit.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_prospects' && q._op === 'update').pop());
    R.ok('Edit saves the email a person typed, marked as entered by a person', pe?.patch?.contact_email === 'sam@runs.example' && pe.patch.contact_source_url === null);
    const mv = await edit.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update').pop());
    R.ok('the waiting message moves from DM to email', mv.patch.channel === 'email' && mv.patch.recipient_email === 'sam@runs.example');
    R.ok('only messages not yet sent', mv.filters.some((f) => f.op === 'in' && f.col === 'state' && JSON.stringify(f.vals) === JSON.stringify(['draft', 'approved'])));
    await edit.close();
    // A rep marks a creator contacted by hand (reached outside SILO).
    // Approve and export from the queue in one press (Blake 2026-11-19).
    {
      const exTables = { ...ctTables, affiliate_outreach_drafts: [...ctTables.affiliate_outreach_drafts.map((x) => (x.id === 'd1' ? { ...x, channel: 'email', recipient_email: 'sam@creator.invalid' } : x.id === 'd2' ? { ...x, channel: 'email', recipient_email: 'gone@creator.invalid' } : x)),
        { id: 'd5', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'approved', channel: 'email', recipient_email: 'other@creator.invalid', subject: 'Hi', body: 'b', created_at: now },
        { id: 'd6', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'approved', channel: 'email', recipient_email: 'third@creator.invalid', subject: 'Hi', body: 'b', created_at: now },
        // The state a row is LEFT in when the clipboard refused (or the mark
        // did): a link was minted and the row is still unsent. The raw link
        // is unrecoverable from its hash, so this row must not be stranded.
        { id: 'd7', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'approved', channel: 'email', recipient_email: 'fourth@creator.invalid', subject: 'Hi', body: 'b', token_id: 'tok-1', created_at: now },
        // Worse again: an EXPORTED row's link went out in the CSV, so it may
        // already be in somebody's inbox even though nobody marked it sent.
        { id: 'd8', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'exported', channel: 'email', recipient_email: 'fifth@creator.invalid', subject: 'Hi', body: 'b', token_id: 'tok-2', exported_at: now, created_at: now }] };
      const ex = await suite.open('/v2/affiliates/index.html', exTables, { ready, rpc: ctRpc,
        edge: { 'affiliate-invite': { status: 200, body: { signup_url: 'https://get-silo.invalid/join?t=abc', expires_at: now } } } });
      ex.on('pageerror', (e) => errors.push(e.message));
      // The test page is plain http, where the browser offers no SubtleCrypto.
      await ex.evaluate(() => { if (!crypto.subtle) Object.defineProperty(crypto, 'subtle', { configurable: true, value: { digest: async () => new Uint8Array(32).buffer } }); });
      await ex.evaluate(() => { window.__files = []; window.__names = []; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__names.push(this.download); return click.call(this); }; const orig = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.__files.push(t)); return orig.call(URL, b); }; });
      await closeDialog(ex);
      await openPlace(ex, 'comms');
      await ex.waitForFunction(() => !!document.querySelector('#outreachBody .af-surface'), null, { timeout: 5000 });
      await toQueue(ex);
      await ex.waitForSelector('#outreachBody [data-act="q-pick"][data-q="msgs"][data-id="d1"]', { timeout: 5000 });
      await ex.click('#outreachBody [data-act="q-pick"][data-q="msgs"][data-id="d1"]');
      await ex.click('#outreachBody [data-act="q-pick"][data-q="msgs"][data-id="d2"]');
      // d2 was deleted by someone else meanwhile: every update of the drafts
      // answers with the rows it really changed, as PostgREST does, and d2 is
      // in none of them.
      await ex.evaluate(() => {
        window.__FIXTURE_UPDATE_RETURNS__ = (table, patch, filters) => {
          if (table !== 'affiliate_outreach_drafts') return undefined;
          const f = filters.filter((x) => x.col === 'id');
          const ids = f.flatMap((x) => (x.op === 'in' ? x.vals : [x.val]));
          return ids.filter((id) => id !== 'd2').map((id) => ({ id }));
        };
      });
      await ex.click('#outreachBody [data-act="q-msg-export"]');
      await ex.click('#outreachBody [data-act="q-msg-export"]');
      // The content, not just the name: __files is filled when Blob.text()
      // resolves, one microtask after the click that pushed the name.
      await ex.waitForFunction(() => (window.__names || []).some((n) => /^outreach-.*\.csv$/.test(n))
        && (window.__files || []).length > 0, null, { timeout: 5000 }).catch(async () => { throw new Error('no CSV: ' + (await ex.evaluate(() => document.getElementById('status')?.textContent))); });
      const file = await ex.evaluate(() => window.__files.join('\n'));
      R.has(file, 'sam@creator.invalid', 'the CSV carries the ticked message\'s email');
      R.has(file, 'https://get-silo.invalid/join?t=abc', 'and its personal sign-up link');
      R.not(file, 'other@creator.invalid', 'and not a message nobody ticked');
      R.not(file, 'gone@creator.invalid', 'nor a ticked one that was no longer a draft');
      R.has(await text(ex, '#status'), 'no longer drafts', 'and it says one was left out');
      const ups = await ex.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update').map((q) => [q.patch.state, (q.filters.find((f) => f.op === 'in' && f.col === 'id') || {}).vals]));
      R.eq(ups, [['approved', ['d1', 'd2']], ['exported', ['d1']]], 'the ticked messages are approved, and only the one really approved is exported');
      // The CSV is in the overflow menu now, not a button on a channel tab.
      // It exports everything waiting, which is exactly why it has to leave
      // the DMs out: there is no address to mail, and the queue's own export
      // no longer stands between this press and the rows.
      await ex.click('#outreachBody [data-act="comms-more"]');
      await ex.waitForFunction(() => !!document.querySelector('#afDialogBody [data-act="outreach-export"]'), null, { timeout: 5000 });
      R.has(await text(ex, '#afDialogBody'), 'Export everything waiting as CSV', 'the CSV is one press away, named for what it does');
      await ex.evaluate(() => { window.__files = []; window.__names = []; });
      await ex.click('#afDialogBody [data-act="outreach-export"]');
      await ex.click('#afDialogBody [data-act="outreach-export"]');
      await ex.waitForFunction(() => (window.__files || []).length > 0, null, { timeout: 5000 })
        .catch(async () => { throw new Error('no CSV from the menu: ' + (await ex.evaluate(() => document.getElementById('status')?.textContent))); });
      const all = await ex.evaluate(() => window.__files.join('\n'));
      R.has(all, 'other@creator.invalid', 'exporting everything takes the approved email message');
      R.not(all, 'samruns', 'and never a creator with no email, who is reached by DM');
      // An email you send yourself: one press copies it with the REAL personal
      // link in place of {signup_link}, and marks it sent -- the by-hand email
      // route was the one that pasted a placeholder (Blake 2026-12-07).
      await closeDialog(ex);
      await toQueue(ex);
      await ex.waitForSelector('#outreachBody [data-act="draft-copy-send"][data-id="d5"]', { timeout: 5000 });
      R.has(await text(ex, '#outreachBody'), 'Personal invite link', 'an email row names the link its message carries');
      await ex.evaluate(() => {
        window.__COPIED__ = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.__COPIED__ = x; } } });
      });
      await ex.click('#outreachBody [data-act="draft-copy-send"][data-id="d5"]');
      await ex.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'
        && q.filters.some((f) => f.col === 'id' && f.val === 'd5')), null, { timeout: 5000 });
      const copied = await ex.evaluate(() => window.__COPIED__ || '');
      R.has(copied, 'https://get-silo.invalid/join?t=abc', 'the copy carries their own sign-up link');
      R.ok('even in a message somebody edited the placeholder out of', /b\s*\n\s*\n\s*https:/.test(copied));
      R.ok('and never the placeholder', !copied.includes('{signup_link}'));
      // A refused clipboard must not strand the row. Nothing is marked, the
      // text is shown so the link in it can be taken by hand, and the row --
      // which now carries a minted link -- offers a replacement instead of
      // only "Mark sent", which would claim a send of a link nobody has.
      await ex.evaluate(() => {
        window.__COPIED__ = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
      });
      const before6 = await ex.evaluate(() => window.__QUERIES__.length);
      await ex.click('#outreachBody [data-act="draft-copy-send"][data-id="d6"]');
      await ex.waitForFunction(() => /clipboard refused/i.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(ex, '#status'), 'https://get-silo.invalid/join?t=abc', 'a refused clipboard shows the message with its link, to take by hand');
      R.ok('and nothing is marked sent', !(await ex.evaluate((n) => window.__QUERIES__.slice(n).some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'
        && q.filters.some((f) => f.col === 'id' && f.val === 'd6')), before6)));
      R.ok('a row left with a minted link offers a replacement, not just Mark sent',
        !!(await ex.$('#outreachBody [data-act="draft-copy-send"][data-id="d7"]')) && !!(await ex.$('#outreachBody [data-act="draft-sent-now"][data-id="d7"]')));
      R.has(await ex.evaluate(() => document.querySelector('#outreachBody [data-act="draft-copy-send"][data-id="d7"]').textContent), 'Copy a new link',
        'and the press says it is a new link, not a copy of the one already minted');
      await ex.evaluate(() => {
        window.__COPIED__ = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.__COPIED__ = x; } } });
      });
      // Replacing a link is asked twice: the one minted before it may already
      // be in somebody's inbox (an exported row's CSV link, or a copy whose
      // only failure was the marking). The arming press says so, where a
      // hover title would never reach a touch screen.
      const before7 = await ex.evaluate(() => window.__QUERIES__.length);
      await ex.click('#outreachBody [data-act="draft-copy-send"][data-id="d7"]');
      R.has(await ex.evaluate(() => document.querySelector('#outreachBody [data-act="draft-copy-send"][data-id="d7"]').textContent), 'old link stops working',
        'the first press asks again and says what it costs, on screen');
      R.ok('and mints nothing yet', !(await ex.evaluate((n) => window.__QUERIES__.slice(n).some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'), before7))
        && !(await ex.evaluate(() => window.__COPIED__)));
      R.ok("an exported row's link is replaced the same way, never in one press",
        await ex.evaluate(() => document.querySelector('#outreachBody [data-act="draft-copy-send"][data-id="d8"]')?.dataset.confirm === '1'));
      await ex.click('#outreachBody [data-act="draft-copy-send"][data-id="d7"]');
      await ex.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'
        && q.filters.some((f) => f.col === 'id' && f.val === 'd7')), null, { timeout: 5000 });
      R.has(await ex.evaluate(() => window.__COPIED__ || ''), 'https://get-silo.invalid/join?t=abc', 'the replacement press copies a link too');
      R.has(await text(ex, '#status'), 'stopped working', 'and says plainly that the link minted before it stopped working');
      await ex.close();
    }
    // ── Access: a grant may name one program, a share may name creators ──
    // (20261121210000.) Both are additive, so the page has to read right in
    // BOTH database states: before the migration and after it.
    {
      const PSIDE = '66666666-6666-4666-8666-666666666666';
      const scoped = { ...tables,
        affiliate_programs: [tables.affiliate_programs[0], { ...tables.affiliate_programs[0], id: PSIDE, name: 'Wholesale', slug: 'wholesale' }],
        profiles: [tables.profiles[0], { id: 'u2', name: 'Robin Reps', email: 'robin@brand.invalid', role: 'member', is_active: true }],
        affiliate_program_managers: [
          { id: 'g1', company_entity_id: CO, user_id: 'u1', program_id: null, created_at: now },
          { id: 'g2', company_entity_id: CO, user_id: 'u2', program_id: PROG, created_at: now },
        ],
        entity_memberships: [{ entity_id: CO, user_id: 'u1' }, { entity_id: CO, user_id: 'u2' }] };
      const sc = await suite.open('/v2/affiliates/index.html', scoped, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      sc.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(sc);
      await openRecords(sc);
      await recTab(sc, 'team');
      const team = await text(sc, '#recordsBody');
      R.has(team, 'All programs', 'a grant that names no program says so');
      R.has(team, 'Creators only', 'and one that names a program names it');
      R.ok('the grant form asks which program', !!(await sc.$('#recordsBody #mgrProgram')));
      // The form is read by id, so a second copy of it in a hidden panel
      // would have the page send whatever that one holds.
      R.eq(await sc.evaluate(() => [document.querySelectorAll('#mgrUser').length, document.querySelectorAll('#mgrProgram').length]), [1, 1],
        'and the form exists once on the page');
      await sc.selectOption('#recordsBody #mgrUser', 'u2');
      await sc.selectOption('#recordsBody #mgrProgram', PSIDE);
      await sc.click('#recordsBody [data-act="add-manager"]');
      await sc.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_program_managers' && q._op === 'insert'), null, { timeout: 5000 });
      const gr = await sc.evaluate(() => { const r = window.__QUERIES__.filter((q) => q.table === 'affiliate_program_managers' && q._op === 'insert').pop().rows; return Array.isArray(r) ? r[0] : r; });
      R.eq([gr?.user_id, gr?.program_id], ['u2', PSIDE], 'and grants exactly the program picked');
      await sc.close();
    }
    // Before the migration there is no program_id column, and the page must
    // still list who can run Studio rather than showing nothing.
    {
      const old = { ...tables,
        affiliate_program_managers: [{ id: 'g1', company_entity_id: CO, user_id: 'u1', created_at: now }] };
      const og = await suite.open('/v2/affiliates/index.html', old, { ready, rpc: { can_manage_affiliate_programs: true },
        missingColumns: { affiliate_program_managers: ['program_id'] } });
      og.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(og);
      await openRecords(og);
      await recTab(og, 'team');
      const oldTeam = await text(og, '#recordsBody');
      R.has(oldTeam, 'Dana Ops', 'the grant list still renders with the column missing');
      R.has(oldTeam, 'All programs', 'and every grant reads as what it is: all of them');
      R.ok('with no program picker, so nothing is sent that the database would refuse', !(await og.$('#mgrProgram')));
      await og.selectOption('#recordsBody #mgrUser', 'u1');
      await og.click('#recordsBody [data-act="add-manager"]');
      await og.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_program_managers' && q._op === 'insert'), null, { timeout: 5000 });
      const og1 = await og.evaluate(() => { const r = window.__QUERIES__.filter((q) => q.table === 'affiliate_program_managers' && q._op === 'insert').pop().rows; return Array.isArray(r) ? r[0] : r; });
      R.ok('the insert names no program at all', !('program_id' in (og1 || {})));
      await og.close();
    }
    // A share is for everyone in the program until somebody is named.
    {
      const shared = { ...tables,
        affiliates: [tables.affiliates[0],
          { id: 'aff2', company_entity_id: CO, program_id: PROG, display_name: 'Robin Rides', contact_email: 'robin@creator.invalid', status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now },
          { id: 'aff3', company_entity_id: CO, program_id: PROG, display_name: 'Gone', contact_email: 'gone@creator.invalid', status: 'ended', terms_version_accepted: 2, terms_accepted_at: now, created_at: now }],
        affiliate_feed_audience: [] };
      const sh = await suite.open('/v2/affiliates/index.html', shared, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
          affiliate_feed_set_audience: (a) => ({ named: (a.p_affiliates || []).length }) } });
      sh.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(sh);
      await sh.click('#tabs [data-tab="share"]');
      await sh.waitForSelector('#shareBody [data-act="share-tab"][data-k="shared"]', { timeout: 5000 });
      await sh.click('#shareBody [data-act="share-tab"][data-k="shared"]');
      await sh.waitForFunction(() => /Trail Hat/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      R.has(await text(sh, '#shareBody'), 'Everyone', 'a share nobody is named on is for everyone');
      await sh.click('#shareBody [data-act="feed-who"][data-id="f1"]');
      await sh.waitForSelector('#afDialogBody .af-who', { timeout: 5000 });
      const ticked = await sh.evaluate(() => [...document.querySelectorAll('#afDialogBody .af-who')].filter((x) => x.checked).length);
      R.eq(ticked, 0, 'the dialog opens on what the share means now: nobody named, so nothing ticked');
      const offered = await sh.evaluate(() => [...document.querySelectorAll('#afDialogBody .af-who')].map((x) => x.value));
      R.eq(offered, [AFF, 'aff2'], 'and offers the creators still in the program, not the ones who left');
      await sh.check(`#afDialogBody .af-who[value="${AFF}"]`);
      await sh.click('#afDialogBody [data-act="feed-who-save"]');
      await sh.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_feed_set_audience'), null, { timeout: 5000 });
      const setArgs = await sh.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_feed_set_audience').pop().args);
      R.eq([setArgs.p_item, setArgs.p_affiliates], ['f1', [AFF]], 'saving names the whole audience of that share in one call');
      R.eq(setArgs.p_scope, [AFF, 'aff2'], 'and says which creators it offered, so a save replaces only within them');
      // Which is only honest if the list really is the whole program, so the
      // read is paged and the dialog says so when it is not.
      R.ok('the creator list is read in pages',
        await sh.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliates' && q._op === 'select' && Array.isArray(q.range))));
      R.not(await text(sh, '#afDialogBody'), 'Not every creator', 'and with the whole program read it does not warn about a partial list');
      // Two steps would leave the share open to the whole program in between,
      // and open for good if the second never landed.
      R.ok('and never empties the table on its own',
        !(await sh.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_feed_audience' && (q._op === 'delete' || q._op === 'insert')))));
      await sh.close();
    }
    // A share with somebody named says how many of the program see it, and
    // ticking nobody gives it back to everyone.
    {
      const named = { ...tables,
        affiliates: [tables.affiliates[0],
          { id: 'aff2', company_entity_id: CO, program_id: PROG, display_name: 'Robin Rides', contact_email: 'robin@creator.invalid', status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now }],
        affiliate_feed_audience: [{ id: 'x1', company_entity_id: CO, feed_item_id: 'f1', affiliate_id: AFF }] };
      const nm = await suite.open('/v2/affiliates/index.html', named, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
          affiliate_feed_set_audience: (a) => ({ named: (a.p_affiliates || []).length }) } });
      nm.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(nm);
      await nm.click('#tabs [data-tab="share"]');
      await nm.waitForSelector('#shareBody [data-act="share-tab"][data-k="shared"]', { timeout: 5000 });
      await nm.click('#shareBody [data-act="share-tab"][data-k="shared"]');
      await nm.waitForFunction(() => /Trail Hat/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      const shBody = await text(nm, '#shareBody');
      R.has(shBody, '1 of 2', 'a share with somebody named says how many of the program see it');
      R.not(shBody, 'Everyone', 'and does not also claim everyone');
      await nm.click('#shareBody [data-act="feed-who"][data-id="f1"]');
      await nm.waitForSelector('#afDialogBody .af-who', { timeout: 5000 });
      R.eq(await nm.evaluate(() => [...document.querySelectorAll('#afDialogBody .af-who')].filter((x) => x.checked).map((x) => x.value)), [AFF],
        'the dialog opens with the creators already named ticked');
      await nm.uncheck(`#afDialogBody .af-who[value="${AFF}"]`);
      await nm.click('#afDialogBody [data-act="feed-who-save"]');
      await nm.waitForFunction(() => /everyone in this program/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 });
      const emptied = await nm.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_feed_set_audience').pop().args);
      R.eq(emptied.p_affiliates, [], 'ticking nobody hands the share back to everyone, named as such');
      await nm.close();
    }
    ran.push(7); }
    if (part === 8) {
    // A named recipient the dialog cannot show -- here one who has left the
    // program -- is not dropped by a save of the boxes it did show.
    {
      const outside = { ...tables,
        affiliates: [tables.affiliates[0],
          { id: 'aff2', company_entity_id: CO, program_id: PROG, display_name: 'Robin Rides', contact_email: 'robin@creator.invalid', status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now },
          { id: 'aff3', company_entity_id: CO, program_id: PROG, display_name: 'Gone', contact_email: 'gone@creator.invalid', status: 'ended', terms_version_accepted: 2, terms_accepted_at: now, created_at: now }],
        affiliate_feed_audience: [{ id: 'x1', company_entity_id: CO, feed_item_id: 'f1', affiliate_id: 'aff3' }] };
      const ou = await suite.open('/v2/affiliates/index.html', outside, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true,
          affiliate_feed_set_audience: (a) => ({ named: (a.p_affiliates || []).length }) } });
      ou.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ou);
      await ou.click('#tabs [data-tab="share"]');
      await ou.waitForSelector('#shareBody [data-act="share-tab"][data-k="shared"]', { timeout: 5000 });
      await ou.click('#shareBody [data-act="share-tab"][data-k="shared"]');
      await ou.waitForFunction(() => /Trail Hat/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      await ou.click('#shareBody [data-act="feed-who"][data-id="f1"]');
      await ou.waitForSelector('#afDialogBody .af-who', { timeout: 5000 });
      R.eq(await ou.evaluate(() => [...document.querySelectorAll('#afDialogBody .af-who')].map((x) => x.value)), [AFF, 'aff2'],
        'the creator who left the program is not among those offered');
      await ou.check(`#afDialogBody .af-who[value="${AFF}"]`);
      await ou.click('#afDialogBody [data-act="feed-who-save"]');
      await ou.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_feed_set_audience'), null, { timeout: 5000 });
      const ouArgs = await ou.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_feed_set_audience').pop().args);
      R.ok('so the save cannot reach their row: the scope it sends holds only what it showed',
        Array.isArray(ouArgs.p_scope) && !ouArgs.p_scope.includes('aff3'));
      R.eq(ouArgs.p_affiliates, [AFF], 'and it names only the box that was ticked');
      await ou.close();
    }
    // The audience table before the migration: unreadable, and the page says
    // everyone rather than falling over or hiding the shares.
    {
      const noAud = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true },
        broken: ['affiliate_feed_audience'] });
      noAud.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(noAud);
      await noAud.click('#tabs [data-tab="share"]');
      await noAud.waitForSelector('#shareBody [data-act="share-tab"][data-k="shared"]', { timeout: 5000 });
      await noAud.click('#shareBody [data-act="share-tab"][data-k="shared"]');
      await noAud.waitForFunction(() => /Trail Hat/.test(document.getElementById('shareBody')?.textContent || ''), null, { timeout: 5000 });
      const nb = await text(noAud, '#shareBody');
      R.has(nb, 'Trail Hat', 'with the audience table unreadable the shares still render');
      R.has(nb, 'Everyone', 'and read as what every share meant before it existed');
      // And it is not reported as a loading failure: the migration is simply
      // not applied yet, which is a known state, not a fault to alarm anyone.
      const banner = await noAud.evaluate(() => { const el = document.getElementById('status'); return el && !el.hidden ? el.textContent : ''; });
      R.ok('and the page does not cry about data that did not load', !/audience/i.test(banner));
      // Saving replaces the whole audience, so an audience we could not read
      // must not be offered for change: that would hand a narrowed share to
      // the whole program (review of #1350).
      R.ok('and does not offer to change an audience it never read', !(await noAud.$('#shareBody [data-act="feed-who"]')));
      R.ok('while Stop sharing, which needs no audience, stays', !!(await noAud.$('#shareBody [data-act="feed-remove"]')));
      await noAud.close();
    }
    // Setup always shows the application link row (Blake 2026-11-19).
    {
      // Before 20261207200000 the column is not there at all, and then the
      // switch has no row rather than a dead control.
      const pre = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_programs: [{ ...tables.affiliate_programs[0], intake_mode: 'open' }] }, { ready, rpc: { can_manage_affiliate_programs: true } });
      await closeDialog(pre);
      await pre.click('#tabs [data-tab="program"]');
      await pre.waitForSelector('#rowApply', { timeout: 5000 });
      R.ok('a database without the own-approval column shows no switch', !(await pre.$('#rowAutoApproveWrap')));
      await pre.close();
      const inv = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_programs: [{ ...tables.affiliate_programs[0], intake_mode: 'invite_only', auto_approve_applications: false }] }, { ready, rpc: { can_manage_affiliate_programs: true } });
      await closeDialog(inv);
      await inv.click('#tabs [data-tab="program"]');
      await inv.waitForSelector('#rowApply', { timeout: 5000 });
      R.has(await text(inv, '#rowApply'), 'Choose Open applications', 'an invite-only program says how to get the link instead of hiding it');
      R.ok('and an invite-only program offers no own-approval switch', await inv.evaluate(() => document.getElementById('rowAutoApproveWrap')?.hidden === true));
      await inv.click('[data-seg="pIntake"][data-v="open"]');
      await inv.waitForSelector('#rowApply [data-act="copy-text"]', { timeout: 5000 });
      R.ok('choosing Open applications shows the link at once', true);
      // What the link sets in motion, as chips rather than a paragraph
      // (Blake 2026-12-07). Off, a person approves; on, SILO does.
      const rowApply = await text(inv, '#rowApply');
      R.has(rowApply, 'Anyone with the link', 'the application link says who it is for');
      R.has(rowApply, 'You approve', 'and that an application waits for a person while the switch is off');
      await inv.waitForFunction(() => document.getElementById('rowAutoApproveWrap')?.hidden === false, null, { timeout: 5000 });
      R.ok('and the own-approval switch appears with it', true);
      await inv.click('[data-seg="pAutoApprove"][data-v="yes"]');
      await inv.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_programs' && q._op === 'update' && q.patch?.auto_approve_applications === true), null, { timeout: 5000 });
      R.ok('turning it on saves as you go, and sends only that one column as true', true);
      await inv.close();
      // A program that approves its own says so on the link, and its Setup
      // lists what a joining sets off -- state, not switches.
      const au = await suite.open('/v2/affiliates/index.html', { ...tables, affiliate_programs: [{ ...tables.affiliate_programs[0], intake_mode: 'open', auto_approve_applications: true, payout_method: 'paypal_payouts', seeding_enabled: true, seed_discount_percent: 50 }] }, { ready, rpc: { can_manage_affiliate_programs: true } });
      await closeDialog(au);
      await au.click('#tabs [data-tab="program"]');
      await au.waitForSelector('#rowApply [data-act="copy-text"]', { timeout: 5000 });
      R.has(await text(au, '#rowApply'), 'Approved for you', 'with the switch on the link says nobody has to approve');
      const joins = await text(au, '#programBody');
      R.has(joins, 'When someone joins', 'Setup lists what a joining sets off');
      R.has(joins, 'Asked for once, 3 days later', 'including the payout details a PayPal program needs');
      R.has(joins, 'Offered at 50% off', 'and the seeded products, at the program\u2019s own rate');
      R.ok('with no switch to set on any of it', !(await au.evaluate(() => {
        const card = [...document.querySelectorAll('#programBody .bcn-card')].find((c) => /When someone joins/.test(c.textContent || ''));
        return !!card?.querySelector('[data-seg], [data-act]');
      })));
      await au.close();
    }
    const mcp = await suite.open('/v2/affiliates/index.html', { ...ctTables, affiliate_outreach_drafts: [] }, { ready, rpc: ctRpc });
    mcp.on('pageerror', (e) => errors.push(e.message));
    await closeDialog(mcp);
    await mcp.click('#tabs [data-tab="people"]');
    await openProspectMore(mcp, 'p1');
    await mcp.waitForFunction(() => !!document.querySelector('[data-act="prospect-contacted"][data-id="p1"]'), null, { timeout: 5000 });
    await mcp.click('[data-act="prospect-contacted"][data-id="p1"]');
    await mcp.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 });
    // The pop-up redraws on what it NOW offers, not on the creator's status:
    // Mark contacted and Draft message change a draft, not the creator, and a
    // pop-up that did not move left the pressed button there to press again.
    // The fake database does not keep inserts, so the row is put in the
    // fixture by hand and the page re-read, which is the same redraw.
    await mcp.evaluate(() => {
      window.__FIXTURE_TABLES__.affiliate_outreach_drafts.push({ id: 'd-hand', company_entity_id: window.__FIXTURE_TABLES__.affiliate_prospects[0].company_entity_id, program_id: window.__FIXTURE_TABLES__.affiliate_prospects[0].program_id, prospect_id: 'p1', channel: 'email', state: 'sent', created_at: new Date().toISOString() });
    });
    await mcp.click('#afDialogBody [data-act="prospect-contacted"][data-id="p1"]').catch(() => {});
    const gone = await mcp.waitForFunction(() => !document.querySelector('#afDialogBody [data-act="prospect-contacted"][data-id="p1"]'), null, { timeout: 5000 }).then(() => true, () => false);
    R.ok('a creator already marked contacted loses that button in the pop-up, without closing it', gone);
    const mrow = await mcp.evaluate(() => { const r = window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').pop().rows; return Array.isArray(r) ? r[0] : r; });
    R.ok('Mark contacted records a sent message with who marked it', mrow?.state === 'sent' && !!mrow.sent_marked_by && mrow.sent_evidence === 'Contacted by hand' && mrow.prospect_id === 'p1');
    await mcp.close();
    // Reaching out IS the approval (Blake 2026-12-02). One press writes the
    // message AND queues it to send: the old "To approve" queue asked for the
    // same yes a second time, on another tab. The row is still written as a
    // draft and then moved, so every database guard runs exactly as it did
    // when a person pressed Approve.
    {
      const ro = await suite.open('/v2/affiliates/index.html', { ...ctTables, affiliate_outreach_drafts: [] }, { ready, rpc: ctRpc });
      ro.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ro);
      await ro.click('#tabs [data-tab="people"]');
      await ro.waitForFunction(() => !!document.querySelector('#prospectsBody [data-act="prospect-status"][data-id="p1"][data-s="approved"]'), null, { timeout: 5000 });
      R.has(await text(ro, '#prospectsBody'), 'Reach out', 'the press says what it is for, not that it makes a shortlist');
      await ro.click('#prospectsBody [data-act="prospect-status"][data-id="p1"][data-s="approved"]');
      await ro.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 });
      const queued = await ro.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'
        && q.patch?.state === 'approved' && q.filters.some((f) => f.op === 'eq' && f.col === 'state' && f.val === 'draft')
        && q.filters.some((f) => f.op === 'eq' && f.col === 'prospect_id' && f.val === 'p1')), null, { timeout: 5000 }).then(() => true, () => false);
      R.ok('one press writes the message and queues it to send, with no second approval', queued);
      const stamp = await ro.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'approved').pop());
      R.ok('and the approval is stamped with who pressed it and when', !!stamp.patch.approved_by && !!stamp.patch.approved_at);
      R.has(await text(ro, '#status'), 'queued to send', 'and it says so, in the words the list uses');
      await ro.close();
    }
    // ── The unified Studio (Blake 2026-12-15, "Steps 1 and 2") ───────────
    // Opens on Overview; People is one table with stage chips and one button
    // per row; a press never moves the page; a DM is two presses; a person is
    // a page with Prev / Next; the header switcher narrows every list.
    {
      const PROGB = '77777777-7777-4777-8777-777777777777';
      const uniTables = { ...tables,
        affiliate_programs: [...tables.affiliate_programs, { ...tables.affiliate_programs[0], id: PROGB, name: 'Beta', slug: 'beta' }],
        affiliate_prospects: [...tables.affiliate_prospects,
          { id: 'p-app', company_entity_id: CO, program_id: PROG, display_name: 'Ann Applied', platform: 'instagram', handle: '@annapplied', profile_url: 'https://www.instagram.com/annapplied', contact_email: 'ann@creator.invalid', source: 'applied', collected_at: now, evidence: {}, status: 'new' },
          { id: 'p-dm', company_entity_id: CO, program_id: PROGB, display_name: 'Dana Dm', platform: 'instagram', handle: '@danadm', profile_url: 'https://www.instagram.com/danadm', contact_email: null, source: 'serp', collected_at: now, evidence: {}, status: 'approved' }],
        affiliate_outreach_drafts: [...(tables.affiliate_outreach_drafts || []),
          { id: 'dm-u1', company_entity_id: CO, program_id: PROGB, prospect_id: 'p-dm', channel: 'dm', recipient_handle: '@danadm', recipient_email: null, subject: null, body: 'Hi! {signup_link}', state: 'approved', created_at: now, updated_at: now }] };
      const uni = await suite.open('/v2/affiliates/index.html', uniTables, { landing: 'home', rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
      uni.on('pageerror', (e) => errors.push(e.message));
      R.ok('Studio opens on Overview', await uni.evaluate(() => document.querySelector('#tabs .bcn-tab--active')?.dataset.tab === 'home'));
      R.ok('the Message queue tab counts what waits in it', /\d/.test(await uni.evaluate(() => document.querySelector('#tabs [data-tab="comms"] .af-tab-count')?.textContent || '')));
      const home = await text(uni, '#homeBody');
      R.eq(await uni.$$eval('#homeKpis .af-ov-metric', (n) => n.length), 5, 'Overview leads with five numbers');
      R.has(home, 'Needs you', 'Overview lists what needs a person');
      R.has(home, 'From found to earning', 'and the line from found to earning');
      R.has(home, 'Top earners 30d', 'and who is selling');
      R.ok('a DM to send is on Needs you with its own button, in place', !!(await uni.$('#needsYou [data-act="pl-dm-open"][data-id="dm-u1"]')));
      // Somebody who applied is approved by the press, which emails their
      // invite -- an invite is never minted for a person not yet approved.
      await uni.click('#needsYou [data-act="pl-invite"][data-id="p-app"]');
      await uni.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'approved'), null, { timeout: 5000 }).catch(() => {});
      R.ok('Send invite on an applicant approves them first', await uni.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'approved' && q.filters.some((f) => f.col === 'id' && f.val === 'p-app'))));
      await uni.waitForSelector('#homeBody #pressedLine', { timeout: 15000 }).catch(() => {});
      R.ok('and the press stays on Overview', await uni.evaluate(() => document.querySelector('#tabs .bcn-tab--active')?.dataset.tab === 'home'));
      await uni.click('#tabs [data-tab="people"]');
      await uni.waitForSelector('#peopleTable', { timeout: 5000 });
      R.ok('the old sub-tabs are not on the one table', await uni.evaluate(() => document.getElementById('peopleSubtabs').hidden));
      R.ok('Find creators is in plain sight', !!(await uni.$('#peopleBody .af-pl-tools [data-act="people-classic"][data-k="discovery"]')));
      // Three buttons, the rest behind ··· (Blake 2026-12-15: "8>3 is good").
      const toolActs = await uni.$$eval('#peopleBody .af-pl-tools [data-act]', (n) => n.map((b) => b.dataset.act));
      R.eq(toolActs.join(','), 'people-classic,people-add,people-more', 'People has three buttons: Find creators, Add people, ···');
      await uni.click('#peopleBody [data-act="people-more"]');
      const moreActs = await uni.$$eval('#peopleMore [data-act]', (n) => n.map((b) => `${b.dataset.act}:${b.dataset.k || b.dataset.t || ''}`));
      R.ok('··· holds Import reps, Affiliates and codes, Records and Program report', ['people-import:', 'people-classic:affiliates', 'go-tab:records', 'go-tab:overview'].every((x) => moreActs.includes(x)));
      await uni.click('#peopleBody [data-act="people-more"]');
      const stages = await uni.$$eval('#peopleBody .af-stage', (n) => n.map((b) => [...b.children].map((c) => c.textContent.trim()).join(' ')));
      R.ok('stage chips count each stage', stages.includes('4 Everyone') && stages.includes('2 Found') && stages.includes('1 Reaching out') && stages.includes('1 Earning'));
      R.ok('Your customers is a chip right after Everyone', /^\S+ Everyone$/.test(stages[0] || '') && / Your customers$/.test(stages[1] || ''));
      R.ok('every row names its program, as a tag', (await uni.$$('#peopleTable tbody .af-progtag')).length === 4);
      // A DM: the first press copies and opens, and marks nothing.
      await uni.evaluate(() => {
        window.__COPIED__ = null; window.__OPENED__ = null;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { window.__COPIED__ = x; } } });
        window.open = (u) => { window.__OPENED__ = u; return null; };
      });
      R.has(await text(uni, '#peopleTable [data-act="pl-dm-open"][data-id="dm-u1"]'), '↗', 'the DM button is marked as leaving SILO');
      R.eq(await uni.$eval('#peopleTable tr[data-key="p-dm"] a.af-link', (a) => [a.href, a.target]), ['https://www.instagram.com/danadm', '_blank'], 'their platform and handle open their profile in a new tab');
      await uni.click('#peopleTable [data-act="pl-dm-open"][data-id="dm-u1"]');
      await uni.waitForSelector('#peopleTable [data-act="pl-dm-sent"][data-id="dm-u1"]', { timeout: 5000 });
      R.ok('the first DM press copies the message and opens their account', /Hi!/.test(await uni.evaluate(() => window.__COPIED__ || '')) && /instagram\.com\/danadm/.test(await uni.evaluate(() => window.__OPENED__ || '')));
      R.ok('and marks nothing sent', !(await uni.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update'))));
      await uni.click('#peopleTable [data-act="pl-dm-sent"][data-id="dm-u1"]');
      await uni.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update' && q.patch?.state === 'sent'), null, { timeout: 5000 });
      await uni.waitForSelector('#peopleBody #pressedLine.af-pressed--ok', { timeout: 5000 });
      R.has(await text(uni, '#peopleBody #pressedLine'), 'Now in Waiting', 'I sent it marks it sent, and the line says where they are now');
      R.ok('the press never moves the page', await uni.evaluate(() => document.querySelector('#tabs .bcn-tab--active')?.dataset.tab === 'people' && !!document.getElementById('peopleTable')));
      // A chip filters; a press that fails says why and offers Try again.
      await uni.click('#peopleBody .af-stage[data-k="found"]');
      R.eq((await uni.$$eval('#peopleTable tbody tr[data-key]', (n) => n.map((r) => r.dataset.key))).sort(), ['p-app', 'p-nobuy'], 'the Found chip shows the found only');
      await uni.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'affiliate_prospects', code: '42501', times: 5 }, { table: 'affiliate_outreach_drafts', code: '42501', times: 5 }]; window.__FIXTURE_UPDATE_RETURNS__ = (t) => (t === 'affiliate_prospects' ? [] : undefined); });
      await uni.click('#peopleTable [data-act="pl-reach"][data-id="p-nobuy"]');
      await uni.waitForSelector('#peopleBody #pressedLine.af-pressed--bad', { timeout: 5000 });
      R.ok('a failed press says it did not go, with Try again', !!(await uni.$('#peopleBody #pressedLine [data-act="pressed-retry"]')));
      R.ok('and leaves the row where it was', !!(await uni.$('#peopleTable tr[data-key="p-nobuy"]')));
      await uni.evaluate(() => { window.__FAIL_WRITES__ = []; window.__FIXTURE_UPDATE_RETURNS__ = null; });
      // The person page, and Prev / Next through the chip it came from.
      await uni.click('#peopleBody .af-stage[data-k="all"]');
      await uni.click('#peopleTable tr:has-text("Pat Trails") [data-act="person-open"]');
      await uni.waitForSelector('#personPage', { timeout: 5000 });
      const pp = await text(uni, '#personPage');
      R.ok('a person is a page: links, codes, messages, money, history', ['Links', 'Codes', 'Messages', 'Money', 'History', 'PAT10'].every((w) => pp.includes(w)));
      R.ok('with Prev and Next through the list it came from', /\d of 4 in Everyone/.test(await text(uni, '#peopleBody .af-backrow')) && !!(await uni.$('#peopleBody [data-act="person-open"]')));
      await uni.click('#peopleBody [data-act="person-close"]');
      await uni.waitForSelector('#peopleTable', { timeout: 5000 });
      // The program tag sets the header switcher, which narrows the list.
      await uni.click('#peopleTable tr[data-key="p-dm"] .af-progtag');
      await uni.waitForFunction((pg) => document.getElementById('programSel').value === pg, PROGB, { timeout: 5000 });
      R.eq(await uni.$$eval('#peopleTable tbody tr[data-key]', (n) => n.map((r) => r.dataset.key)), ['p-dm'], 'a program tag sets the switcher, and the list shows that program only');
      await uni.selectOption('#programSel', '*');
      await uni.waitForFunction(() => document.querySelectorAll('#peopleTable tbody tr[data-key]').length === 4, null, { timeout: 5000 });
      R.ok('All programs shows everyone again', true);
      // Overview's sales and commission narrow with the switcher too: the
      // company reads carry program_id, which is what the lens filters on.
      R.ok('the company reads of sales and commission carry program_id, so the switcher narrows Overview', await uni.evaluate(() => ['affiliate_attributions', 'affiliate_commission_ledger'].every((t) => {
        const reads = window.__QUERIES__.filter((q) => q.table === t && q._op === 'select' && /order_day/.test(q.columns || ''));
        return reads.length > 0 && reads.every((q) => /\bprogram_id\b/.test(q.columns));
      })));
      if (process.env.UNIFY_SHOT) await uni.screenshot({ path: `${process.env.UNIFY_SHOT}/4-people-two-programs.png`, fullPage: true });
      // Sorting and the platform / has-email filters (Blake's vet 2026-12-15).
      const keys = () => uni.$$eval('#peopleTable tbody tr[data-key]', (n) => n.map((r) => r.dataset.key));
      await uni.click('#peopleFilters [data-act="pl-email"]');
      await uni.waitForFunction(() => document.querySelectorAll('#peopleTable tbody tr[data-key]').length === 2, null, { timeout: 5000 }).catch(() => {});
      const withEmail = await keys();
      R.ok('Has email shows only the people with an email', withEmail.length === 2 && withEmail.includes('p-app') && !withEmail.includes('p-dm') && !withEmail.includes('p-nobuy'));
      await uni.click('#peopleFilters [data-act="pl-email"]');
      await uni.click('#peopleFilters [data-act="pl-platform"][data-k="TikTok"]');
      await uni.waitForFunction(() => document.querySelectorAll('#peopleTable tbody tr[data-key]').length === 1, null, { timeout: 5000 }).catch(() => {});
      R.eq(await keys(), ['p-nobuy'], 'a platform shows the people on it only');
      await uni.click('#peopleFilters [data-act="pl-platform"][data-k=""]');
      await uni.click('#peopleTable [data-act="pl-sort"][data-k="name"]');
      await uni.waitForFunction(() => !!document.querySelector('#peopleTable th[aria-sort="ascending"]'), null, { timeout: 5000 }).catch(() => {});
      const names = await uni.$$eval('#peopleTable tbody tr[data-key] .af-namebtn', (n) => n.map((b) => b.textContent.trim()));
      R.ok('a header sorts the list, names A to Z', names.length === 4 && names.join('|') === [...names].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())).join('|'));
      await uni.click('#peopleTable [data-act="pl-sort"][data-k="name"]');
      const back = await uni.$$eval('#peopleTable tbody tr[data-key] .af-namebtn', (n) => n.map((b) => b.textContent.trim()));
      R.eq(back, [...names].reverse(), 'and a second press flips it');
      // Ticks and a bulk bar on the one table, the same steps as the lists
      // (Blake 2026-12-15: "ensure bulk edits from current in place").
      const patKey = await uni.$eval('#peopleTable tr:has-text("Pat Trails")', (tr) => tr.dataset.key);
      await uni.click('#peopleTable [data-act="pl-pick"][data-k="p-app"]');
      await uni.click(`#peopleTable [data-act="pl-pick"][data-k="${patKey}"]`);
      const bar = await text(uni, '#peopleBulk');
      R.ok('ticking rows shows the bulk bar with steps for each kind of row', /2 selected/.test(bar) && /Reach out 1/.test(bar) && /Pause 1/.test(bar) && /Email 1/.test(bar));
      await uni.click('#peopleBulk [data-act="pl-bulk-aff"][data-s="paused"]');
      await uni.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliates' && q._op === 'update' && q.patch?.status === 'paused'), null, { timeout: 5000 }).catch(() => {});
      R.ok('Pause pauses the ticked affiliate, and only them', await uni.evaluate((k) => window.__QUERIES__.filter((q) => q.table === 'affiliates' && q._op === 'update' && q.patch?.status === 'paused')
        .some((q) => q.filters.some((f) => f.col === 'id' && JSON.stringify(f).includes(k))), AFF));
      await uni.click('#peopleTable [data-act="pl-pick"][data-k="p-app"]').catch(() => {});
      if (!(await uni.$('#peopleBulk'))) await uni.click('#peopleTable [data-act="pl-pick"][data-k="p-app"]');
      await uni.click('#peopleBulk [data-act="pl-bulk-pros"][data-s="rejected"]');
      await uni.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'rejected'), null, { timeout: 5000 }).catch(() => {});
      R.ok('Not a fit on ticked people writes it for them', await uni.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'update' && q.patch?.status === 'rejected'
        && q.filters.some((f) => f.col === 'id' && JSON.stringify(f).includes('p-app')))));
      // The old testing link lands on Studio, keeping what it carried.
      await uni.goto(new URL('/v2/affiliates/studio-next.html?program=x#people', uni.url()).href);
      await uni.waitForURL(/\/affiliates\/index\.html\?program=x#people/, { timeout: 8000 }).catch(() => {});
      R.ok('the old testing link forwards to Studio with its address intact', /\/affiliates\/index\.html\?program=x#people/.test(uni.url()));
      await uni.close();
      // One email can go to affiliates of two programs: each carries its own code.
      {
        const AFFB = '88888888-8888-4888-8888-888888888888';
        const mix = await suite.open('/v2/affiliates/index.html', { ...uniTables, affiliates: [...tables.affiliates,
          { id: AFFB, company_entity_id: CO, program_id: PROGB, display_name: 'Bea Beta', contact_email: 'bea@creator.invalid', status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now }] },
          { landing: 'home', rpc: { can_manage_affiliate_programs: true, can_approve_affiliate_commissions: true } });
        mix.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(mix);
        await mix.click('#tabs [data-tab="people"]');
        if (await mix.$('#peopleBody [data-act="people-line"]')) await mix.click('#peopleBody [data-act="people-line"]');
        await mix.waitForSelector('#peopleTable', { timeout: 5000 });
        for (const n of ['Pat Trails', 'Bea Beta']) {
          const k = await mix.$eval(`#peopleTable tr:has-text("${n}")`, (tr) => tr.dataset.key);
          await mix.click(`#peopleTable [data-act="pl-pick"][data-k="${k}"]`);
        }
        await mix.click('#peopleBulk [data-act="pl-bulk-email"]');
        await mix.waitForSelector('#amCompose', { timeout: 5000 });
        const toBoth = await text(mix, '#amCompose');
        R.ok('Email opens one message to affiliates of both programs', /Email 2 affiliates/.test(toBoth) && toBoth.includes('Pat Trails') && toBoth.includes('Bea Beta'));
        await mix.close();
      }
    }
    // Inbound: someone who found the brand and applied waits on Outreach, not in People.
    const inb = await suite.open('/v2/affiliates/index.html', { ...ctTables, affiliate_prospects: [...ctTables.affiliate_prospects,
      { id: 'pa1', company_entity_id: CO, program_id: PROG, display_name: 'Ava Applies', platform: 'instagram', handle: '@avaapplies', profile_url: 'https://www.instagram.com/avaapplies', contact_email: 'ava@creator.invalid', source: 'applied', status: 'new', collected_at: now, evidence: { note: 'Love the hats' } }] }, { ready, rpc: ctRpc });
    inb.on('pageerror', (e) => errors.push(e.message));
    await inb.click('#tabs [data-tab="people"]');
    if (await inb.$('#peopleBody [data-act="people-line"]')) await inb.click('#peopleBody [data-act="people-line"]');
    await inb.click('#peopleBody [data-act="people-more"]');
    R.ok('the Message queue is a tab of its own, not under People ···', !!(await inb.$('#tabs [data-tab="comms"]')) && !(await text(inb, '#peopleMore')).includes('Message queue'));
    await toFindCreators(inb);
    await closeDialog(inb);
    await openPlace(inb, 'comms');
    await inb.waitForFunction(() => /Ava Applies/.test(document.getElementById('outreachBody').textContent), null, { timeout: 5000 });
    R.has(await text(inb, '#outreachBody'), 'Applied', 'an applicant comes up in the same line, badged');
    R.has(await text(inb, '#outreachBody'), 'Send invite', 'and the button says what it does, which is email them their invite');
    R.ok('an application can be accepted from the line', !!(await inb.$('#outreachBody [data-act="prospect-status"][data-id="pa1"][data-s="approved"]')));
    R.has(await text(inb, '#outreachBody'), 'Love the hats', 'with what they said on the card');
    await closeDialog(inb);
    await inb.click('#tabs [data-tab="people"]');
    R.not(await text(inb, '#prospectsBody'), 'Ava Applies', 'and is not mixed into People to review');
    await inb.close();

    // ── apply page ────────────────────────────────────────────────────────
    const apply = await suite.open('/v2/affiliates/apply.html?c=' + PROG + '&p=creators', {}, { ready: () => !!document.getElementById('form') });
    await apply.fill('#name', 'Lee'); await apply.fill('#email', 'lee@creator.invalid'); await apply.fill('#handle', '@lee');
    R.has(await text(apply, '#hero'), 'Become a Brand A partner', 'the apply page names the brand');
    R.has(await text(apply, '#hero'), '10% of every sale', 'and shows the offer');
    await apply.click('#go');
    await apply.waitForFunction(() => /application is in/.test(document.body.textContent), null, { timeout: 5000 });
    const ap = calls.find((c) => c.action === 'apply');
    R.eq(ap?.company_id, PROG, 'the application carries the company from the link');
    R.eq(ap?.website, '', 'the honeypot is sent empty by a person');
    await apply.close();
    // The same public link signs an affiliate in (Blake 2026-11-17: "apply/login page").
    const both = await suite.open('/v2/affiliates/apply.html?c=' + PROG + '&p=creators', {}, { ready: () => !!document.getElementById('form') });
    await both.click('#seg [data-k="signin"]');
    await both.waitForSelector('#signin', { timeout: 5000 });
    await both.fill('#siEmail', 'lee@creator.invalid'); await both.click('#siGo');
    await both.waitForFunction(() => /sign-in link is on its way/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'signin').pop()?.email, 'lee@creator.invalid', 'the apply page signs an affiliate in');
    await both.close();
    const closed = await suite.open('/v2/affiliates/apply.html?c=' + PROG + '&p=closed', {}, { ready: () => !!document.getElementById('signin') });
    R.ok('a closed program shows sign-in only, no apply form', !(await closed.$('#form')) && !(await closed.$('#seg button')));
    R.has(await text(closed, '#foot'), 'Partners can still sign in', 'and says a partner can still get in');
    await closed.fill('#siEmail', 'lee@creator.invalid'); await closed.click('#siGo');
    await closed.waitForFunction(() => /sign-in link is on its way/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    R.eq(calls.filter((c) => c.action === 'signin').pop()?.email, 'lee@creator.invalid', 'sign-in works with applications closed');
    await closed.close();


    // ── People > Your Customers (20261124030000) ───────────────────────────
    // The repeat buyers to recruit from, and one press into the outreach
    // queue. Proved here because the whole feature is the integrated path:
    // the read is lazy, the ticks exclude who cannot be written to, and the
    // press has to produce a prospect AND a draft the existing queue accepts.
    {
      const CUSTS = [
        { customer_key: 'loyal@buyer.invalid', company_entity_id: CO, name_lc: 'lou loyal', email_lc: 'loyal@buyer.invalid', order_count: 9, lifetime_spend: '1811.40', first_order_at: '2025-02-02T00:00:00Z', last_order_at: '2026-11-01T00:00:00Z', email_consent_state: 'subscribed', sms_consent_state: null, consent_checked_at: '2026-11-24T00:00:00Z' },
        { customer_key: 'quiet@buyer.invalid', company_entity_id: CO, name_lc: 'quin quiet', email_lc: 'quiet@buyer.invalid', order_count: 4, lifetime_spend: '402.00', first_order_at: '2025-03-03T00:00:00Z', last_order_at: '2026-10-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null },
        { customer_key: 'nope@buyer.invalid', company_entity_id: CO, name_lc: 'nat nope', email_lc: 'nope@buyer.invalid', order_count: 6, lifetime_spend: '600.00', first_order_at: '2025-04-04T00:00:00Z', last_order_at: '2026-09-01T00:00:00Z', email_consent_state: 'unsubscribed', sms_consent_state: null, consent_checked_at: '2026-11-24T00:00:00Z' },
        { customer_key: 'cid:5551', company_entity_id: CO, name_lc: 'pos walkin', email_lc: null, order_count: 3, lifetime_spend: '90.00', first_order_at: '2025-05-05T00:00:00Z', last_order_at: '2026-08-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null },
      ];
      const custTables = {
        ...tables,
        company_customer_profiles: CUSTS,
        // Somebody who asked not to be contacted, and a whole domain.
        affiliate_suppressions: [{ id: 's-c1', company_entity_id: CO, kind: 'email', value_normalized: 'nope@buyer.invalid', reason: 'opted_out', created_at: now }],
        affiliate_programs: [{ ...tables.affiliate_programs[0], customer_outreach_subject: null, customer_outreach_body: null }],
      };
      const cu = await suite.open('/v2/affiliates/index.html', custTables, { ready, rpc: { can_manage_affiliate_programs: true } });
      cu.on('pageerror', (e) => errors.push(`customers: ${e.message}`));

      // LAZY: nothing is read until the sub-tab is opened. People must not get
      // slower for everybody who never looks at this list.
      // Find (the landing view) reads the scan tables, the full list reads
      // profiles: none of them before the sub-tab is opened.
      const readsBefore = await cu.evaluate(() => window.__QUERIES__.filter((q) => ['company_customer_profiles', 'affiliate_customer_scans', 'affiliate_customer_social'].includes(q.table)).length);
      R.eq(readsBefore, 0, 'Your Customers reads nothing until it is opened');

      await toClassic(cu, 'customers');
      // Hunt is the landing view; these checks are about the full list.
      await cu.click('#customersBody [data-act="cust-view"][data-k="all"]');
      await cu.waitForFunction(() => {
        const el = document.getElementById('customersBody');
        return !!el && !el.hidden && /Lou Loyal/.test(el.textContent || '');
      }, null, { timeout: 5000 });
      if (process.env.CUST_SHOT) { await cu.setViewportSize({ width: 1280, height: 900 }); await (await cu.$('#customersBody')).screenshot({ path: process.env.CUST_SHOT }); }
      // In place: the People chips stay above it, no separate screen.
      R.ok('Your customers opens in place under the People chips', await cu.evaluate(() => !!document.querySelector('#peopleBody .af-stage.is-on[data-k="customers"]')
        && !document.querySelector('#peopleBody [data-act="people-line"]') && !document.getElementById('peopleTable') && document.getElementById('peopleSubtabs').hidden));
      R.ok('and its chip shows the customer count once read', await cu.evaluate(() => /^[\d,]+$/.test(document.querySelector('#peopleBody .af-stage[data-k="customers"] b')?.textContent.trim() || '')));
      await cu.click('#peopleBody [data-act="people-stage"][data-k="all"]');
      R.ok('Everyone brings the one table back and hides the customers', await cu.evaluate(() => !!document.getElementById('peopleTable') && document.getElementById('customersBody').hidden));
      await cu.click('#peopleBody [data-act="people-stage"][data-k="customers"]');
      await cu.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });
      const body = await text(cu, '#customersBody');
      R.has(body, 'Lou Loyal', 'the list renders, with the stored lowercase name cased back');
      R.has(body, '1,811', 'lifetime spend is shown');
      R.has(body, 'not checked yet', 'an unmeasured consent says so');
      // Checked on that customer's OWN row: "unsubscribed" appears elsewhere
      // on the page for somebody who really did unsubscribe.
      const quietRow = await cu.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')]
        .map((tr) => tr.textContent || '').find((t) => /Quin Quiet/.test(t)) || '');
      R.has(quietRow, 'not checked yet', 'the unmeasured row says it has not been checked');
      R.ok('and is never shown as unsubscribed', !/unsubscribed/i.test(quietRow));

      // The default read: ranked by orders, and no consent predicate at all --
      // consent is a filter, never a gate (Blake 2026-11-24).
      const firstRead = await cu.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'company_customer_profiles' && !q.head)[0]);
      R.eq((firstRead?.orders || []).map((o) => o.col),
        ['order_count', 'lifetime_spend', 'last_order_at', 'customer_key'],
        'ranked by orders, then spend, then recency, and tie-broken on a unique column so a row cannot appear on two pages');
      R.eq(firstRead?.orders?.[0]?.opts?.ascending, false, 'most orders first');
      R.eq((firstRead?.filters || []).filter((f) => f.col === 'email_consent_state').length, 0,
        'the default applies no consent filter: opt-in narrows the list, it does not gate it');
      R.ok('and the window is on the last order',
        (firstRead?.filters || []).some((f) => f.col === 'last_order_at' && f.op === 'gte'));

      // Filtering TO "not checked yet" is an IS NULL, not a comparison with
      // the word -- no row holds it, so the list would read as "nobody".
      await openCustFilters(cu);
      await cu.selectOption('#custConsent', 'unmeasured');
      await cu.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'company_customer_profiles'
        && (q.filters || []).some((f) => f.col === 'email_consent_state' && f.op === 'is')), null, { timeout: 5000 });
      R.ok('"not checked yet" reads as IS NULL', true);
      await cu.selectOption('#custConsent', 'any');
      await cu.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });

      // Who can be ticked: not the customer with no email (nothing to write
      // to) and not the one who asked not to be contacted.
      const picks = await cu.evaluate(() => [...document.querySelectorAll('#customersBody [data-act="cust-pick"]')].map((el) => el.dataset.k));
      R.ok('a customer with no email cannot be ticked', !picks.includes('cid:5551'));
      R.ok('nor can somebody on the do-not-contact list', !picks.includes('nope@buyer.invalid'));
      R.ok('the rest can', picks.includes('loyal@buyer.invalid') && picks.includes('quiet@buyer.invalid'));
      R.has(body, 'on your do-not-contact list', 'and the row says why rather than silently losing its tick box');

      // One press: a prospect and a draft, into the queue that already exists.
      await cu.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]');
      await cu.waitForSelector('#customersBody [data-act="cust-add"]', { timeout: 5000 });
      await cu.click('#customersBody [data-act="cust-add"]');
      await cu.waitForFunction(() => /draft/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const pros = await cu.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_prospects' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
      R.eq([pros?.source, pros?.status, pros?.platform], ['customer', 'approved', 'other'],
        'a picked customer becomes an ordinary prospect, recorded as coming from your customers');
      R.eq(pros?.contact_email, 'loyal@buyer.invalid', 'identified by email, which is what the relaxed constraint allows');
      R.eq([pros?.handle, pros?.profile_url], [null, null], 'and claims no channel it has not found');
      R.eq(pros?.evidence?.order_count, 9, 'carrying the order facts for whoever reads the row');
      const draft = await cu.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
      R.eq([draft?.channel, draft?.recipient_email, draft?.state], ['email', 'loyal@buyer.invalid', undefined],
        'the draft is an ordinary email draft, left in the queue to be approved');
      // {signup_link} is still a token here, exactly as it is for a creator:
      // the personal link is minted at send time, not written into the draft.
      R.has(String(draft?.body || ''), '{signup_link}', 'the message keeps the signup token for the send to fill');
      R.ok('the message is filled in, not left as tokens', !/\{name\}|\{brand\}|\{commission\}|\{orders_line\}/.test(String(draft?.body || '')));
      R.has(String(draft?.body || ''), 'Lou', 'addressed to them by name');
      R.has(String(draft?.body || ''), '9 times', 'and leans on them already being a customer');
      R.ok('the creator pitch is not reused on a customer', !/through a search|found your/i.test(String(draft?.body || '')));
      await cu.close();
    }

    ran.push(8); }
    if (part === 9) {
    // ── Your Customers: the four ways Add to outreach can go wrong ────────
    // All four come from the same fact: there are TWO writes per customer and
    // a browser has no transaction, so every one of these is about what the
    // page does when the database, another tab, or the clock interferes.
    {
      const CUST1 = [{ customer_key: 'loyal@buyer.invalid', company_entity_id: CO, name_lc: 'lou loyal', email_lc: 'loyal@buyer.invalid', order_count: 9, lifetime_spend: '1811.40', first_order_at: '2025-02-02T00:00:00Z', last_order_at: '2026-11-01T00:00:00Z', email_consent_state: 'subscribed', sms_consent_state: null, consent_checked_at: '2026-11-24T00:00:00Z' },
        { customer_key: 'quiet@buyer.invalid', company_entity_id: CO, name_lc: 'quin quiet', email_lc: 'quiet@buyer.invalid', order_count: 4, lifetime_spend: '402.00', first_order_at: '2025-03-03T00:00:00Z', last_order_at: '2026-10-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null }];
      const base = { ...tables, company_customer_profiles: CUST1, affiliate_suppressions: [],
        affiliate_programs: [{ ...tables.affiliate_programs[0], customer_outreach_subject: null, customer_outreach_body: null }] };
      const openCust = async (fx) => {
        const pg = await suite.open('/v2/affiliates/index.html', fx, { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`customer-writes: ${e.message}`));
        return pg;
      };
      const showList = async (pg) => {
        await toClassic(pg, 'customers');
        // Hunt is the landing view; these checks are about the full list.
        await pg.click('#customersBody [data-act="cust-view"][data-k="all"]');
        await pg.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });
      };
      const press = async (pg, key) => {
        await pg.click(`#customersBody [data-act="cust-pick"][data-k="${key}"]`);
        await pg.waitForSelector('#customersBody [data-act="cust-add"]', { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-add"]');
        await pg.waitForFunction(() => /draft|added|could not/i.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        return text(pg, '#status');
      };
      const inserts = (pg, table) => pg.evaluate((t) => window.__QUERIES__.filter((x) => x.table === t && x._op === 'insert')
        .map((x) => (Array.isArray(x.rows) ? x.rows[0] : x.rows)), table);

      // 1 ── The same customer added twice, from two tabs. This tab loaded
      // before the other one wrote, so its own list cannot know -- the
      // database's identity index is what refuses the second prospect, and
      // the press has to ADOPT that row rather than report a failure, or one
      // person ends up with two prospects and two signup links.
      {
        const pg = await openCust(base);
        await showList(pg);
        await pg.evaluate(([co, prg]) => {
          window.__FIXTURE_TABLES__.affiliate_prospects.push({ id: 'p-other-tab', company_entity_id: co, program_id: prg, display_name: 'Lou Loyal', platform: 'other', handle: null, profile_url: null, contact_email: 'loyal@buyer.invalid', source: 'customer', status: 'approved', collected_at: new Date().toISOString(), evidence: { order_count: 9 } });
          window.__FAIL_WRITES__ = [{ table: 'affiliate_prospects', code: '23505', times: 1 }];
        }, [CO, PROG]);
        const st = await press(pg, 'loyal@buyer.invalid');
        const tried = await inserts(pg, 'affiliate_prospects');
        R.eq(tried.length, 1, 'the duplicate prospect is attempted once, not retried into existence');
        const dr = await inserts(pg, 'affiliate_outreach_drafts');
        R.eq(dr.length, 1, 'and the customer still gets exactly one message');
        R.eq(dr[0]?.prospect_id, 'p-other-tab', 'written against the prospect that already existed, not a second one');
        R.ok('the press does not report a failure for a duplicate it resolved', !/could not be added/.test(st));
        await pg.close();
      }

      // 2 ── The prospect lands and the message does not. The pair is not
      // atomic from a browser, so a retry has to FINISH it: reporting
      // "already in the program" would leave an approved customer prospect
      // that nobody will ever be messaged from.
      {
        const pg = await openCust(base);
        await showList(pg);
        await pg.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'affiliate_outreach_drafts', code: 'XX000', times: 1 }]; });
        const first = await press(pg, 'loyal@buyer.invalid');
        R.has(first, 'could not be added', 'a draft that fails is reported, not counted as created');
        const madeP = (await inserts(pg, 'affiliate_prospects'))[0];
        R.eq(madeP?.contact_email, 'loyal@buyer.invalid', 'the prospect was written before the failure');

        await pg.close();

        // The retry, from the state that press left behind: the customer is
        // an approved prospect and has no message. This is a fresh page
        // because that is how it is really met -- the operator comes back.
        const half = { ...base, affiliate_prospects: [...tables.affiliate_prospects,
          { id: 'p-half-done', company_entity_id: CO, program_id: PROG, display_name: 'Lou Loyal', platform: 'other', handle: null, profile_url: null, contact_email: 'loyal@buyer.invalid', source: 'customer', status: 'approved', collected_at: now, evidence: { order_count: 9 } }],
          affiliate_outreach_drafts: [] };
        const pg2 = await openCust(half);
        await showList(pg2);
        const second = await press(pg2, 'loyal@buyer.invalid');
        R.has(second, 'finished from an earlier attempt', 'the retry says it completed the interrupted one');
        const dr = await inserts(pg2, 'affiliate_outreach_drafts');
        R.eq(dr.length, 1, 'the retry writes the missing message');
        R.eq(dr[0]?.prospect_id, 'p-half-done', 'against the prospect that was already there');
        R.eq((await inserts(pg2, 'affiliate_prospects')).length, 0,
          'and makes no second prospect for the same person');
        await pg2.close();
      }

      // 3 ── A filter changed while the read was in flight, and the OLD read
      // lands last. Dropping the change leaves the old rows under the new
      // filter, so a customer outside the chosen segment stays tickable; and
      // letting the late read land puts them back after the right rows were
      // shown. The first read is held on its own so it resolves AFTER the
      // second, which is the order a slow network really produces.
      {
        const pg = await openCust(base);
        await pg.evaluate(() => {
          window.__releaseFirst = null;
          let held = false;
          window.__HOLD_READ__ = (q) => {
            if (held || q.table !== 'company_customer_profiles' || q.head) return null;
            held = true;
            return new Promise((r) => { window.__releaseFirst = r; });
          };
        });
        await toClassic(pg, 'customers');
        // Hunt is the landing view; these checks are about the full list.
        await pg.click('#customersBody [data-act="cust-view"][data-k="all"]');
        await pg.waitForFunction(() => typeof window.__releaseFirst === 'function', null, { timeout: 5000 });
        await openCustFilters(pg);
        await pg.selectOption('#custConsent', 'subscribed');
        // The newer read lands first and draws the subscribed list.
        await pg.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });
        // Now the older, unfiltered read lands.
        await pg.evaluate(() => window.__releaseFirst());
        await pg.waitForTimeout(300);
        // Any redraw reads what is held, so force one: the old rows, if they
        // were kept, would reappear here.
        await toClassic(pg, 'customers');
        await pg.waitForTimeout(100);
        const shown = await text(pg, '#customersBody');
        R.ok('the late, unfiltered read does not replace the subscribed list', !/Quin Quiet/.test(shown));
        const picks = await pg.evaluate(() => [...document.querySelectorAll('#customersBody [data-act="cust-pick"]')].map((el) => el.dataset.k));
        R.eq(picks, ['loyal@buyer.invalid'], 'and nobody outside the chosen segment is tickable');
        await pg.close();
      }

      // 4 ── A mixed queue redrafted from the creator template. Source
      // decides the template, so editing the creator pitch and pressing
      // Redraft cannot overwrite a customer's message with "we found your
      // channel through a search".
      {
        const mixed = { ...base,
          // The Template chip is offered only once the creator template's
          // columns exist, so the program row carries them.
          affiliate_programs: [{ ...base.affiliate_programs[0], outreach_subject: null, outreach_body: null }],
          affiliate_prospects: [
            tables.affiliate_prospects[0],
            { id: 'p-cust', company_entity_id: CO, program_id: PROG, display_name: 'Lou Loyal', platform: 'other', handle: null, profile_url: null, contact_email: 'loyal@buyer.invalid', source: 'customer', status: 'approved', collected_at: now, evidence: { order_count: 9, found_via: 'your own customers' } },
          ],
          affiliate_outreach_drafts: [
            { id: 'd-creator', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', state: 'draft', channel: 'dm', recipient_handle: '@samruns', subject: 'Hi', body: 'old creator text', created_at: now },
            { id: 'd-cust', company_entity_id: CO, program_id: PROG, prospect_id: 'p-cust', state: 'draft', channel: 'email', recipient_email: 'loyal@buyer.invalid', subject: 'Hi', body: 'old customer text', created_at: now },
          ] };
        const pg = await openCust(mixed);
        await openPlace(pg, 'comms');
        await pg.waitForFunction(() => !!document.getElementById('outreachBody')?.innerHTML.trim(), null, { timeout: 5000 });
        await commsMenu(pg, 'template');
        await pg.click('[data-act="tpl-redraft"]');
        await pg.click('[data-act="tpl-redraft"]');   // the confirm
        await pg.waitForFunction(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update').length >= 2, null, { timeout: 5000 });
        const ups = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'update')
          .map((q) => ({ id: (q.filters || []).find((f) => f.col === 'id')?.val, body: String(q.patch?.body || '') })));
        const cust = ups.find((u) => u.id === 'd-cust');
        const creator = ups.find((u) => u.id === 'd-creator');
        R.ok('a customer in the queue is redrafted from the CUSTOMER template', !!cust && /9 times/.test(cust.body));
        R.ok('and is never told their channel was found in a search', !!cust && !/through a search|found your/i.test(cust.body));
        R.ok('while the creator in the same queue still gets the creator pitch', !!creator && /through a search|found your/i.test(creator.body));
        await pg.close();
      }
    }

    // ── Your Customers: Find their social accounts (20261124170000) ───────
    // One press scans the slice on screen; progress is live counts and never
    // a cost; a press while one runs is impossible from the page; results
    // land in a Social column; and Add to outreach carries what was found
    // as evidence without claiming the prospect's identity column.
    {
      const SC = [
        { customer_key: 'loyal@buyer.invalid', company_entity_id: CO, name_lc: 'lou loyal', email_lc: 'loyal@buyer.invalid', order_count: 9, lifetime_spend: '1811.40', first_order_at: '2025-02-02T00:00:00Z', last_order_at: '2026-11-01T00:00:00Z', email_consent_state: 'subscribed', sms_consent_state: null, consent_checked_at: '2026-11-24T00:00:00Z' },
        { customer_key: 'quiet@buyer.invalid', company_entity_id: CO, name_lc: 'quin quiet', email_lc: 'quiet@buyer.invalid', order_count: 4, lifetime_spend: '402.00', first_order_at: '2025-03-03T00:00:00Z', last_order_at: '2026-10-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null },
        { customer_key: 'check@buyer.invalid', company_entity_id: CO, name_lc: 'cy check', email_lc: 'check@buyer.invalid', order_count: 3, lifetime_spend: '190.00', first_order_at: '2025-04-04T00:00:00Z', last_order_at: '2026-09-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null },
        { customer_key: 'under@buyer.invalid', company_entity_id: CO, name_lc: 'una under', email_lc: 'under@buyer.invalid', order_count: 3, lifetime_spend: '210.00', first_order_at: '2025-04-04T00:00:00Z', last_order_at: '2026-09-01T00:00:00Z', email_consent_state: null, sms_consent_state: null, consent_checked_at: null },
      ];
      const SOCIAL = [{ id: 'cs2', company_entity_id: CO, program_id: null, customer_key: 'under@buyer.invalid', status: 'below', match_basis: 'name_only', match_score: 40, platform: 'instagram', handle: '@una', profile_url: 'https://www.instagram.com/una', followers: 312, followers_approx: false, followers_quote: '312 Followers', source_url: 'https://www.instagram.com/una', checked_at: now },
        { id: 'cs1', company_entity_id: CO, program_id: PROG, customer_key: 'loyal@buyer.invalid', scan_id: 'scan1', display_name: 'Lou Loyal', status: 'found', match_basis: 'city', match_score: 82, platform: 'instagram', handle: '@lou', profile_url: 'https://www.instagram.com/lou', followers: 1204, followers_approx: false, followers_quote: '1,204 Followers', source_url: 'https://www.instagram.com/lou', checked_at: now },
        // Over the bar, tied by the name alone: Check, never Likely.
        { id: 'cs3', company_entity_id: CO, program_id: null, customer_key: 'check@buyer.invalid', scan_id: 'scan1', display_name: 'Cy Check', status: 'found', match_basis: 'name_only', match_score: 30, platform: 'instagram', handle: '@cycheck', profile_url: 'https://www.instagram.com/cycheck', followers: 90000, followers_approx: false, followers_quote: '90K Followers', source_url: 'https://www.instagram.com/cycheck', checked_at: now }];
      const scanRow = (o) => ({ id: 'scan1', company_entity_id: CO, program_id: PROG, status: 'running', requested: 500, checked: 240, found: 6, below: 0, no_count: 0, ambiguous: 0, not_found: 0, failed: 0, min_followers: 750, error_message: null, started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString(), finished_at: null, ...o });
      const fx = (scan) => ({ ...tables, company_customer_profiles: SC, affiliate_suppressions: [],
        affiliate_customer_scans: [scanRow(scan)], affiliate_customer_social: SOCIAL,
        affiliate_programs: [{ ...tables.affiliate_programs[0], customer_outreach_subject: null, customer_outreach_body: null }] });
      const openScan = async (scan) => {
        const pg = await suite.open('/v2/affiliates/index.html', fx(scan), { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`customer-scan: ${e.message}`));
        const calls = [];
        await pg.route('**/functions/v1/affiliate-research', (route) => {
          calls.push(JSON.parse(route.request().postData() || '{}'));
          return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ scan_id: 'scan2' }) });
        });
        await toClassic(pg, 'customers');
        // Hunt is the landing view; these checks are about the full list.
        await pg.click('#customersBody [data-act="cust-view"][data-k="all"]');
        await pg.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || '')
          && !!document.getElementById('custScanLine'), null, { timeout: 5000 });
        return { pg, calls };
      };

      // The tab counts agree with the list (Blake 2026-11-24: "check says 76
      // then shows 67"): a find whose customer was erased since is left out
      // of its count too, even past the first 1,000 stored answers.
      {
        const filler = Array.from({ length: 1000 }, (_, i) => ({ id: `cf${String(i).padStart(4, '0')}`, company_entity_id: CO, program_id: null, customer_key: `f${i}@buyer.invalid`, status: 'found', match_basis: 'name_only', match_score: 30, platform: 'instagram', handle: `@f${i}`, profile_url: `https://www.instagram.com/f${i}`, followers: 900, checked_at: now }));
        const gone = { id: 'cz9999', company_entity_id: CO, program_id: null, customer_key: 'gone@buyer.invalid', status: 'found', match_basis: 'name_only', match_score: 30, platform: 'instagram', handle: '@gone', profile_url: 'https://www.instagram.com/gone', followers: 5000, checked_at: now };
        const goneProfile = { ...SC[2], customer_key: 'gone@buyer.invalid', email_lc: 'gone@buyer.invalid', name_lc: 'gus gone', email_consent_state: 'redacted' };
        const pg = await suite.open('/v2/affiliates/index.html', { ...fx({ status: 'done', finished_at: now }), company_customer_profiles: [...SC, goneProfile], affiliate_customer_social: [...SOCIAL, ...filler, gone] }, { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`customer-hunt-counts: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForFunction(() => !!document.querySelector('#customersBody [data-act="cust-hunt-tier"][data-k="check"]'), null, { timeout: 5000 }).catch(() => {});
        R.has(await text(pg, '#customersBody [data-act="cust-hunt-tier"][data-k="check"]'), '1,001', 'Check counts what its list can show: an erased customer past the first page is left out');
        await pg.close();
      }

      // Hunt, the landing view (Blake 2026-11-24): a live module while it
      // runs, then only the people it brought back, never the whole list.
      {
        const pg = await suite.open('/v2/affiliates/index.html', fx({ filters: { want: 25 } }), { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`customer-hunt: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForFunction(() => !!document.getElementById('custHuntLive') && /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        R.ok('Hunt is what opens', await pg.evaluate(() => document.querySelector('#customersBody [data-act="cust-view"][data-k="hunt"]')?.classList.contains('bcn-tab--active') === true));
        const live = await text(pg, '#custHuntLive');
        R.has(live, 'Found 6 of 25 · 240 checked', 'a running hunt counts finds against what was asked for');
        R.has(live, 'Just checked: Lou Loyal', 'and the last people it checked, so it visibly moves');
        R.eq(await pg.evaluate(() => document.querySelector('#custHuntLive .af-hunt-meter i')?.style.width), '24%', 'with a bar that fills as finds come back');
        R.ok('never a cost', !/\$|cost|spend|budget|credit/i.test(live));
        R.ok('and no second press while it runs', await pg.evaluate(() => document.querySelector('#customersBody [data-act="cust-scan"]')?.disabled === true));
        const shown = await text(pg, '#customersBody table');
        R.ok('only the Likely finds over the bar come back, never the whole customer list', /Lou Loyal/.test(shown) && !/Quin Quiet/.test(shown) && !/Una Under/.test(shown));
        R.ok('a name-only find over the bar is not with the Likely ones', !/Cy Check/.test(shown));
        R.has(shown, 'Likely 82', 'each find shows its match score');
        // The list's own read (not the hidden-count read, which also names
        // the erased state) carries the consent filter.
        const pq = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'company_customer_profiles' && /email_consent_state\.not\.in/.test(JSON.stringify(q.filters || []))).pop());
        R.ok('only a find who has since been erased drops out', /redacted/.test(JSON.stringify(pq?.filters || null)) && !/unsubscribed/.test(JSON.stringify(pq?.filters || null)));
        await pg.click('#customersBody [data-act="cust-hunt-tier"][data-k="more"]');
        await pg.waitForFunction(() => /Una Under/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const more = await text(pg, '#customersBody table');
        R.ok('"Under the bar" holds the smaller accounts', /Una Under/.test(more) && !/Lou Loyal/.test(more));
        await pg.click('#customersBody [data-act="cust-hunt-tier"][data-k="check"]');
        await pg.waitForFunction(() => /Cy Check/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const chk = await text(pg, '#customersBody table');
        R.ok('"Check" holds the finds over the bar the score is not sure of', /Cy Check/.test(chk) && !/Lou Loyal/.test(chk) && !/Una Under/.test(chk));
        R.has(chk, 'Check 30', 'with their score');
        await pg.close();
      }

      // Statuses in place (Blake 2026-12-16: "ensure we don't have to jump
      // from queue to queue to see said statuses"): a find pressed stays
      // where it was with what the press did, Not a fit has an Undo, and
      // All lists every find with its stage.
      {
        // The real RPC's rule: Not a fit never touches Do not contact or a
        // row already Not a fit; Restore moves only Not a fit.
        const applyReview = `(a) => { const t = window.__FIXTURE_TABLES__.affiliate_customer_social; let n = 0;
          for (const r of t) {
            if (!(a.p_keys || []).includes(r.customer_key)) continue;
            if (a.p_review == null ? r.review !== 'not_fit' : (r.review === a.p_review || r.review === 'suppressed')) continue;
            r.review = a.p_review; n += 1;
          } return n; }`;
        const pg = await suite.open('/v2/affiliates/index.html', fx({ status: 'done', finished_at: now }), { ready, rpc: { can_manage_affiliate_programs: true, affiliate_customer_social_review: applyReview } });
        pg.on('pageerror', (e) => errors.push(`customer-kept: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForFunction(() => /Lou Loyal/.test(document.querySelector('#customersBody table')?.textContent || ''), null, { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]');
        await pg.waitForSelector('#customersBody [data-act="cust-review"][data-s="not_fit"]', { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-review"][data-s="not_fit"]');
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs1')?.review === 'not_fit'
          && /Not a fit · Archive/.test(document.querySelector('#customersBody table')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const kept = await pg.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')].map((tr) => tr.textContent).find((t) => /Lou Loyal/.test(t)) || '');
        R.has(kept, 'Not a fit · Archive', 'a find marked Not a fit stays on the list it was on, saying where it went');
        R.ok('with an Undo', !!(await pg.$('#customersBody [data-act="cust-undo"][data-k="loyal@buyer.invalid"]')));
        R.ok('the success line is still in view', await pg.evaluate(() => { const el = document.getElementById('status'); const r = el?.getBoundingClientRect(); return !!el && !el.hidden && r.bottom > 0 && r.top < innerHeight; }));
        await pg.click('#customersBody [data-act="cust-undo"][data-k="loyal@buyer.invalid"]');
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs1')?.review === null
          && !document.querySelector('#customersBody [data-act="cust-undo"]'), null, { timeout: 5000 }).catch(() => {});
        R.eq(await pg.evaluate(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs1')?.review), null, 'Undo puts the find back on the working list');
        R.ok('and the row reads as a working find again', /Likely/.test(await pg.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')].map((tr) => tr.textContent).find((t) => /Lou Loyal/.test(t)) || '')));
        // All: every find, whatever stage, with its stage in a column.
        await pg.evaluate(() => { window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs3').review = 'suppressed'; });
        R.ok('the finds list has an All chip', !!(await pg.$('#customersBody [data-act="cust-hunt-tier"][data-k="all"]')));
        await pg.click('#customersBody [data-act="cust-hunt-tier"][data-k="all"]');
        await pg.waitForFunction(() => { const t = document.querySelector('#customersBody table')?.textContent || ''; return /Lou Loyal/.test(t) && /Cy Check/.test(t) && /Una Under/.test(t); }, null, { timeout: 5000 }).catch(() => {});
        const rowsAll = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#customersBody tbody tr')].map((tr) => [tr.textContent.match(/Lou Loyal|Cy Check|Una Under/)?.[0], tr.textContent])));
        R.ok('All lists every find', !!rowsAll['Lou Loyal'] && !!rowsAll['Cy Check'] && !!rowsAll['Una Under']);
        R.has(rowsAll['Lou Loyal'] || '', 'Likely', 'each with its stage: Likely');
        R.has(rowsAll['Cy Check'] || '', 'Archive', 'Archive');
        R.has(rowsAll['Una Under'] || '', 'Under the bar', 'Under the bar');
        // Review of #1768: Not a fit on a mixed selection labels only the finds
        // it changed. Do not contact is final, so that row keeps its stage.
        await pg.click('#customersBody [data-act="cust-pick"][data-k="check@buyer.invalid"]');
        await pg.click('#customersBody [data-act="cust-pick"][data-k="under@buyer.invalid"]');
        await pg.waitForSelector('#customersBody [data-act="cust-review"][data-s="not_fit"]', { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-review"][data-s="not_fit"]');
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs2')?.review === 'not_fit'
          && /Not a fit · Archive/.test(document.querySelector('#customersBody table')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const rowsMix = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#customersBody tbody tr')].map((tr) => [tr.textContent.match(/Lou Loyal|Cy Check|Una Under/)?.[0], tr.textContent])));
        R.has(rowsMix['Una Under'] || '', 'Not a fit · Archive', 'a find the press changed is labelled with it');
        R.ok('a Do not contact find the press could not change keeps its own stage, with no Undo', !/Not a fit/.test(rowsMix['Cy Check'] || '') && /Archive/.test(rowsMix['Cy Check'] || '')
          && !(await pg.$('#customersBody [data-act="cust-undo"][data-k="check@buyer.invalid"]')));
        await pg.evaluate(() => { for (const id of ['cs1', 'cs2']) window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === id).review = null; });
        await pg.click('#customersBody [data-act="cust-hunt-tier"][data-k="all"]');
        // Wait for the reload itself: Una reads Under the bar again only once it lands.
        await pg.waitForFunction(() => [...document.querySelectorAll('#customersBody tbody tr')].some((tr) => /Una Under/.test(tr.textContent) && /Under the bar/.test(tr.textContent)), null, { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]');
        await pg.click('#customersBody [data-act="cust-pick"][data-k="under@buyer.invalid"]');
        // A NEW row object: the fixture hands the page its own objects, so an
        // edit in place would change what the page already holds too.
        await pg.evaluate(() => { const t = window.__FIXTURE_TABLES__.affiliate_customer_social; const i = t.findIndex((r) => r.id === 'cs1'); t[i] = { ...t[i], review: 'suppressed' }; });
        await pg.waitForSelector('#customersBody [data-act="cust-review"][data-s="not_fit"]', { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-review"][data-s="not_fit"]');
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs2')?.review === 'not_fit'
          && /Not a fit · Archive/.test(document.querySelector('#customersBody table')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        await pg.waitForTimeout(400);
        const rowsStale = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#customersBody tbody tr')].map((tr) => [tr.textContent.match(/Lou Loyal|Cy Check|Una Under/)?.[0], tr.textContent])));
        R.ok('a find made Do not contact elsewhere never reads Not a fit after the reload', !/Not a fit/.test(rowsStale['Lou Loyal'] || '') && /Archive/.test(rowsStale['Lou Loyal'] || '')
          && !(await pg.$('#customersBody [data-act="cust-undo"][data-k="loyal@buyer.invalid"]')));
        await pg.close();
      }
      // The All lens shows archived finds alongside eligible ones. It
      // must not let a mixed outreach press undo Archive, including a find
      // archived in another tab after the selection was made.
      {
        const archiveFx = fx({ status: 'done', finished_at: now });
        archiveFx.affiliate_customer_social = SOCIAL.map((r) => r.id === 'cs3' ? { ...r, review: 'not_fit' } : r);
        const pg = await suite.open('/v2/affiliates/index.html', archiveFx, { ready, rpc: { can_manage_affiliate_programs: true, affiliate_customer_social_review: 1 } });
        pg.on('pageerror', (e) => errors.push(`customer-archive-outreach: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForSelector('#customersBody [data-act="cust-hunt-tier"][data-k="all"]');
        await pg.click('#customersBody [data-act="cust-hunt-tier"][data-k="all"]');
        for (const key of ['check@buyer.invalid', 'under@buyer.invalid', 'loyal@buyer.invalid']) {
          await pg.click(`#customersBody [data-act="cust-pick"][data-k="${key}"]`);
        }
        await pg.evaluate(() => {
          const t = window.__FIXTURE_TABLES__.affiliate_customer_social;
          const i = t.findIndex((r) => r.id === 'cs2');
          t[i] = { ...t[i], review: 'not_fit' };
        });
        await pg.click('#customersBody [data-act="cust-add"]');
        await pg.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_customer_social_review'
          && q.args?.p_review === 'shortlisted'), null, { timeout: 5000 }).catch(() => {});
        const actions = await pg.evaluate(() => {
          const q = window.__QUERIES__;
          const inserted = (table, key) => q.filter((x) => x.table === table && x._op === 'insert')
            .flatMap((x) => [x.rows].flat()).map((r) => r?.[key]);
          return {
            prospects: inserted('affiliate_prospects', 'contact_email'),
            drafts: inserted('affiliate_outreach_drafts', 'recipient_email'),
            shortlisted: q.filter((x) => x.table === 'rpc:affiliate_customer_social_review' && x.args?.p_review === 'shortlisted')
              .flatMap((x) => x.args.p_keys),
          };
        });
        R.eq(actions.prospects, ['loyal@buyer.invalid'], 'only the working find gets a prospect on mixed All outreach');
        R.eq(actions.drafts, ['loyal@buyer.invalid'], 'neither the visible nor the newly archived find gets a draft');
        R.eq(actions.shortlisted, ['loyal@buyer.invalid'], 'outreach never overwrites either archive state');
        R.has(await text(pg, '#status'), '2 archived, not added', 'the result reports the archived selections');
        await pg.close();
      }
      // Blake 2026-12-16 on #1768: a kept find is re-read, never shown from a
      // copy. A customer erased between the page load and the press drops out.
      {
        const applyReview = `(a) => { const t = window.__FIXTURE_TABLES__.affiliate_customer_social; let n = 0;
          for (const r of t) if ((a.p_keys || []).includes(r.customer_key)) { r.review = a.p_review; n += 1; } return n; }`;
        const pg = await suite.open('/v2/affiliates/index.html', fx({ status: 'done', finished_at: now }), { ready, rpc: { can_manage_affiliate_programs: true, affiliate_customer_social_review: applyReview } });
        pg.on('pageerror', (e) => errors.push(`customer-kept-erased: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForFunction(() => /Lou Loyal/.test(document.querySelector('#customersBody table')?.textContent || ''), null, { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]');
        await pg.evaluate(() => { const t = window.__FIXTURE_TABLES__.company_customer_profiles; const i = t.findIndex((r) => r.customer_key === 'loyal@buyer.invalid'); t[i] = { ...t[i], email_consent_state: 'redacted' }; });
        await pg.waitForSelector('#customersBody [data-act="cust-review"][data-s="not_fit"]', { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-review"][data-s="not_fit"]');
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_customer_social.find((r) => r.id === 'cs1')?.review === 'not_fit'
          && /Not a fit/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        await pg.waitForTimeout(400);
        R.ok('a find whose customer was erased since is not brought back from a kept copy', !/Lou Loyal/.test(await text(pg, '#customersBody')));
        await pg.close();
      }
      // Discovery: a creator pressed Not a fit stays on New, saying so,
      // until the filter changes.
      {
        const pg = await suite.open('/v2/affiliates/index.html', tables, { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`discovery-kept: ${e.message}`));
        await pg.evaluate(() => { window.__FIXTURE_UPDATE_RETURNS__ = (table, patch, filters) => {
          if (table !== 'affiliate_prospects') return undefined;
          const id = (filters || []).find((f) => f.col === 'id')?.val;
          const row = window.__FIXTURE_TABLES__.affiliate_prospects.find((r) => r.id === id);
          if (row) Object.assign(row, patch);
          return undefined;
        }; });
        await toDiscovery(pg);
        await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="new"]');
        await pg.click('#prospectsBody [data-act="prospect-more"][data-id="p1"]');
        await pg.waitForSelector('#afDialogBody [data-act="prospect-status"][data-s="rejected"][data-id="p1"]', { timeout: 5000 });
        await pg.click('#afDialogBody [data-act="prospect-status"][data-s="rejected"][data-id="p1"]');
        await closeDialog(pg);
        await pg.waitForFunction(() => window.__FIXTURE_TABLES__.affiliate_prospects.find((r) => r.id === 'p1')?.status === 'rejected'
          && /rejected/i.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        await pg.waitForTimeout(300);
        R.ok('a creator marked Not a fit stays on the list they were on', !!(await pg.$('#prospectsBody [data-act="prospect-more"][data-id="p1"]')));
        R.ok('and their row says where they went', /archiv|not a fit|rejected/i.test(await pg.evaluate(() => document.querySelector('#prospectsBody [data-act="prospect-more"][data-id="p1"]')?.closest('tr, article, .af-item')?.textContent || '')));
        await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="approved"]');
        await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="new"]');
        await pg.waitForFunction(() => document.querySelector('#prospectsBody [data-act="prospect-filter"][data-f="new"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 }).catch(() => {});
        R.ok('changing the filter shows the list as stored', !(await pg.$('#prospectsBody [data-act="prospect-more"][data-id="p1"]')));
        await pg.close();
      }

      // A scan already running: its progress, no second press, and it keeps
      // refreshing on its own.
      {
        const { pg } = await openScan({});
        R.has(await text(pg, '#custScanLine'), 'Scanning… 240 of 500 checked · 6 found', 'a running scan shows live counts');
        R.ok('the scan bar never shows a cost', !/\$|cost|spend|budget|credit/i.test(await text(pg, '.af-cust-scan')));
        const reads0 = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_customer_scans').length);
        await pg.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_customer_scans').length > n, reads0, { timeout: 7000 }).catch(() => {});
        R.ok('progress refreshes by itself while the scan runs', await pg.evaluate((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_customer_scans').length > n, reads0));
        const lou = await pg.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')].map((tr) => tr.innerHTML).find((h) => /Lou Loyal/.test(h)) || '');
        R.has(lou, '@lou · 1.2K', 'a found account shows its handle and stated followers');
        R.has(lou, 'href="https://www.instagram.com/lou"', 'linked to the profile');
        R.has(lou, 'Likely 82', 'a find with a Likely score says so, with the score');
        const cy = await pg.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')].map((tr) => tr.innerHTML).find((h) => /Cy Check/.test(h)) || '');
        R.has(cy, 'Check 30', 'a find tied to them by name alone says Check, to be looked at');
        R.ok('and is not shown as likely', !/Likely/.test(cy));
        R.has(lou, 'data-act="cust-social-reject"', 'a manager can mark it "Not them"');
        const quin = await pg.evaluate(() => [...document.querySelectorAll('#customersBody tbody tr')].map((tr) => tr.textContent || '').find((t) => /Quin Quiet/.test(t)) || '');
        R.ok('a customer not yet scanned shows a dash, not "none found"', /—/.test(quin) && !/None found/.test(quin));
        await pg.close();
      }

      // A finished scan: press again and the function gets the slice on screen.
      {
        const { pg, calls } = await openScan({ status: 'done', checked: 500, found: 12, finished_at: now });
        R.has(await text(pg, '#custScanLine'), 'Last scan: 500 of 500 checked · 12 found.', 'a finished scan says what it found');
        R.ok('the full list has no second Hunt button', await pg.evaluate(() => !document.querySelector('#customersBody [data-act="cust-scan"]')));
        await pg.click('#customersBody [data-act="cust-view"][data-k="hunt"]');
        await pg.waitForSelector('#custScanTerms', { timeout: 5000 }).catch(() => {});
        await pg.fill('#custScanTerms', 'MLB, baseball').catch(() => {});
        await pg.click('#customersBody [data-act="cust-scan"]');
        await pg.waitForFunction(() => /Searching/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const call = calls.find((c) => c.action === 'customer_scan');
        R.eq(call?.terms, 'MLB, baseball', 'the Niche words box rides on the press, to be saved as the company\'s words');
        R.ok('the press calls the scan', !!call);
        R.eq([call?.finds, call?.filters?.minOrders, call?.filters?.consent, call?.filters?.sort], [25, 3, 'any', 'orders'], 'with the finds wanted and the slice the person is looking at');
        R.ok('never a company id from the page', !('company_entity_id' in (call || {})));
        R.ok('and no program: the scan is the company\'s, the program is chosen at Add to outreach', !!call && !('program_id' in call));
        const progFilter = (t) => window.__QUERIES__.filter((q) => q.table === t).some((q) => (q.filters || []).some((f) => f.col === 'program_id'));
        R.ok('the scan progress is read for the company, not one program', await pg.evaluate(progFilter, 'affiliate_customer_scans') === false
          && await pg.evaluate((t) => window.__QUERIES__.some((q) => q.table === t), 'affiliate_customer_scans'));
        R.ok('and so are the finds', await pg.evaluate(progFilter, 'affiliate_customer_social') === false
          && await pg.evaluate((t) => window.__QUERIES__.some((q) => q.table === t), 'affiliate_customer_social'));
        await pg.waitForFunction(() => !!document.getElementById('custHuntLive'), null, { timeout: 5000 }).catch(() => {});
        R.has(await text(pg, '#custHuntLive'), 'Searching your customers', 'and the live module shows at once');

        // Unsubscribed is a view like any other: they are found too.
        await openCustFilters(pg);
        await pg.selectOption('#custConsent', 'unsubscribed');
        await pg.waitForFunction(() => !!document.getElementById('custScanLine'), null, { timeout: 5000 }).catch(() => {});
        R.ok('an unsubscribed view is never told nobody can be looked up', !/never looked up/.test(await text(pg, '#customersBody')));
        await pg.selectOption('#custConsent', 'any');
        await pg.waitForFunction(() => /Lou Loyal/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });
        await pg.click('#customersBody [data-act="cust-view"][data-k="all"]');
        await openCustFilters(pg);
        await pg.waitForFunction(() => !!document.getElementById('custSocial'), null, { timeout: 5000 });

        // Found accounts only: a filter on the list, by this program's finds.
        const inBefore = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'company_customer_profiles' && (q.filters || []).some((f) => f.op === 'in')).length);
        await openCustFilters(pg);
        await pg.selectOption('#custSocial', 'found');
        await pg.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'company_customer_profiles' && (q.filters || []).some((f) => f.op === 'in' && f.col === 'customer_key')).length > n, inBefore, { timeout: 5000 }).catch(() => {});
        const inq = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'company_customer_profiles' && (q.filters || []).some((f) => f.op === 'in')).pop());
        R.ok('"Found accounts only" narrows the list to who was found', (inq?.filters || []).some((f) => f.op === 'in' && (f.vals || []).includes('loyal@buyer.invalid') && !(f.vals || []).includes('quiet@buyer.invalid')));
        R.ok('including an account under the bar, as the list shows it', (inq?.filters || []).some((f) => f.op === 'in' && (f.vals || []).includes('under@buyer.invalid')));
        await pg.selectOption('#custSocial', 'any');
        await pg.waitForFunction(() => /Quin Quiet/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 });

        // "Not them" goes through the database's own gate, by row id.
        await pg.click('#customersBody [data-act="cust-social-reject"]');
        await pg.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'rpc:affiliate_customer_social_reject'), null, { timeout: 5000 }).catch(() => {});
        const rej = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'rpc:affiliate_customer_social_reject').pop());
        R.eq(rej?.args, { p_id: 'cs1' }, '"Not them" marks that one find, by id');

        // Add to outreach carries the find as evidence, not as the identity.
        await pg.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]');
        await pg.click('#customersBody [data-act="cust-add"]');
        await pg.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q._op === 'insert'), null, { timeout: 5000 }).catch(() => {});
        const pros = await pg.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_prospects' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
        R.eq(pros?.evidence?.social?.profile_url, 'https://www.instagram.com/lou', 'the found profile travels with the prospect');
        R.eq(pros?.evidence?.social?.followers, 1204, 'with the count the result stated');
        R.eq(pros?.profile_url, null, 'but not as its identity, which a Discovery prospect of the same profile would refuse');
        await pg.close();
      }

      // Show every prospect; the tag decides the path (Blake 2026-11-24):
      // an unsubscribed customer is listed, tagged, and reached by DM only.
      {
        const unsub = { ...SC[0], customer_key: 'opt@buyer.invalid', email_lc: 'opt@buyer.invalid', name_lc: 'ola optout', email_consent_state: 'unsubscribed' };
        const unsubFind = { ...SOCIAL[1], id: 'cs9', customer_key: 'opt@buyer.invalid', display_name: 'Ola Optout', handle: '@ola', profile_url: 'https://www.instagram.com/ola', source_url: 'https://www.instagram.com/ola', match_score: 90 };
        const pg = await suite.open('/v2/affiliates/index.html', { ...fx({ status: 'done', finished_at: now }), company_customer_profiles: [...SC, unsub], affiliate_customer_social: [...SOCIAL, unsubFind] }, { ready, rpc: { can_manage_affiliate_programs: true } });
        pg.on('pageerror', (e) => errors.push(`customer-unsub: ${e.message}`));
        await toClassic(pg, 'customers');
        await pg.waitForFunction(() => /Ola Optout/.test(document.getElementById('customersBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        const shown = await text(pg, '#customersBody table');
        R.ok('an unsubscribed customer who was found is listed', /Ola Optout/.test(shown));
        R.ok('tagged unsubscribed, DM only', /unsubscribed\s*DM only/i.test(shown));
        await pg.click('#customersBody [data-act="cust-pick"][data-k="opt@buyer.invalid"]').catch(() => {});
        await pg.click('#customersBody [data-act="cust-add"]').catch(() => {});
        await pg.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert'), null, { timeout: 5000 }).catch(() => {});
        const dr = await pg.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
        R.eq(dr?.channel, 'dm', 'their message is a DM to send by hand');
        R.eq(dr?.recipient_email ?? null, null, 'and never an email');
        R.eq(dr?.recipient_handle, 'https://www.instagram.com/ola', 'to the account Find matched');
        // Consent is re-read at the press: somebody a sync turned
        // unsubscribed after the list loaded still gets a DM, never email.
        // Let the reload after the first Add land first, so the list holds
        // the OLD consent when it flips.
        await pg.waitForFunction(() => /queued to send on Outreach/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
        await pg.waitForTimeout(800);
        // A NEW row object: the fake may hand the page the same objects, and
        // editing one in place would change the page's snapshot too.
        await pg.evaluate(() => { const t = window.__FIXTURE_TABLES__.company_customer_profiles; const i = t.findIndex((r) => r.customer_key === 'loyal@buyer.invalid'); t[i] = { ...t[i], email_consent_state: 'unsubscribed' }; });
        const before = await pg.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').length);
        await pg.waitForSelector('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]', { timeout: 5000 }).catch(() => {});
        await pg.click('#customersBody [data-act="cust-pick"][data-k="loyal@buyer.invalid"]').catch(() => {});
        await pg.click('#customersBody [data-act="cust-add"]').catch(() => {});
        await pg.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').length > n, before, { timeout: 5000 }).catch(() => {});
        const dr2 = await pg.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
        R.ok('unsubscribed since the list loaded: a DM, never an email', dr2?.channel === 'dm' && !dr2?.recipient_email && dr2?.recipient_handle === 'https://www.instagram.com/lou');
        await pg.close();
      }
    }

    ran.push(9); }
    if (part === 10) {
    // People sit above programs (Blake 2026-11-24: "people is above
    // programs"). Discovery lists everybody found, in any program, once each,
    // with a line per program; the picker is hidden; a button works in the
    // program of its own row; Add pushes somebody into another program.
    {
      const PROGB = '66666666-6666-4666-8666-666666666666';
      const other = (id, o) => ({ ...tables.affiliate_prospects[0], id, program_id: PROGB, customer_match_status: 'unknown', customer_match_score: null, customer_match_basis: null, ...o });
      const pool = {
        ...tables,
        affiliate_programs: [...tables.affiliate_programs, { ...tables.affiliate_programs[0], id: PROGB, name: 'Beta', slug: 'beta', niche: 'beta niche',
          outreach_subject: 'Beta pitch for {name}', outreach_body: 'Beta body {signup_link}' }],
        affiliate_prospects: [...tables.affiliate_prospects,
          // Invited, not signed up: somebody who signed up is an affiliate and
          // is not in Discovery at all (Blake 2026-11-25).
          other('pb1', { display_name: 'Pat Pool', handle: '@patpool', profile_url: 'https://www.youtube.com/@patpool', status: 'invited', source_id: 'sB', reviewed_by: 'someone', affiliate_id: 'affB' }),
          other('pb6', { display_name: 'Sid Signed', handle: '@sidsigned', profile_url: 'https://www.youtube.com/@sidsigned', status: 'signed_up' }),
          // The same person as this program's own Sam Runs: one card, two lines.
          other('pb2', { display_name: 'Sam Runs again', status: 'approved' }),
          // Do not contact: listed, never offered to another program.
          other('pb3', { display_name: 'Dee Nope', handle: '@nope', profile_url: 'https://www.youtube.com/@nope', status: 'suppressed' }),
          // Found for Beta and waiting for review.
          // On the do-not-contact list by address only; their row says new.
          other('pb5', { display_name: 'Sue Listed', handle: '@suelisted', profile_url: 'https://www.youtube.com/@suelisted', contact_email: 'sue@listed.invalid', status: 'new' }),
          other('pb4', { display_name: 'Nia New', handle: '@nianew', profile_url: 'https://www.youtube.com/@nianew', contact_email: 'nia@creator.invalid', status: 'new', source: 'ai_research' })],
        // The same affiliate in Beta too: one person, two memberships.
        affiliates: [...tables.affiliates, { ...tables.affiliates[0], id: 'affB2', program_id: PROGB }],
        affiliate_suppressions: [...(tables.affiliate_suppressions || []), { id: 'sup-sue', company_entity_id: CO, kind: 'email', value_normalized: 'sue@listed.invalid', reason: 'opted_out', created_at: now }],
        affiliate_outreach_drafts: [{ id: 'dB', company_entity_id: CO, program_id: PROG, prospect_id: 'p1', channel: 'email', recipient_email: 'sam@only.invalid', subject: 'First program only draft', body: 'x', state: 'draft', created_at: now }],
      };
      const pg = await suite.open('/v2/affiliates/index.html', pool, { ready, rpc: { can_manage_affiliate_programs: true } });
      pg.on('pageerror', (e) => errors.push(`people-pool: ${e.message}`));
      await toDiscovery(pg);
      R.ok('People shows the header switcher, on All programs', await pg.evaluate(() => !!document.getElementById('programSel')?.offsetParent && document.getElementById('programSel').value === '*'));
      await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]');
      await pg.waitForFunction(() => /Pat Pool/.test(document.getElementById('prospectsBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const shown = await text(pg, '#prospectsBody');
      R.ok('Discovery lists creators found for another program', /Pat Pool/.test(shown) && /Nia New/.test(shown));
      R.ok('somebody who signed up is not in Discovery, even under All', !/Sid Signed/.test(shown));
      const samCards = await pg.$$eval('#prospectsBody .af-item--catalog', (els) => els.filter((e) => /Sam Runs/.test(e.querySelector('.af-catalog-name')?.textContent || '')));
      R.eq(samCards.length, 1, 'somebody in two programs is one card');
      const samCard = await pg.$$eval('#prospectsBody .af-item--catalog', (els) => (els.find((e) => /Sam Runs/.test(e.querySelector('.af-catalog-name')?.textContent || ''))?.textContent || ''));
      R.ok('with a line for each program they are in', samCard.includes(tables.affiliate_programs[0].name) && samCard.includes('Beta'));
      // New in one program, shortlisted in the other: the Shortlisted filter
      // shows the shortlisted program's row, and More holds every program.
      await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="approved"]');
      await pg.waitForSelector('#prospectsBody [data-act="prospect-more"][data-id="pb2"]', { timeout: 5000 }).catch(() => {});
      R.ok('Shortlisted shows the program they are shortlisted in', !!(await pg.$('#prospectsBody [data-act="prospect-more"][data-id="pb2"]')));
      await pg.click('#prospectsBody [data-act="prospect-more"][data-id="pb2"]').catch(() => {});
      await pg.waitForFunction(() => document.getElementById('afDialog')?.open, null, { timeout: 5000 }).catch(() => {});
      const moreText = await pg.evaluate(() => document.getElementById('afDialog')?.textContent || '');
      R.ok('More lists each program they are in with its own buttons', moreText.includes(tables.affiliate_programs[0].name) && moreText.includes('Beta')
        && await pg.evaluate(() => !!document.querySelector('#afDialog [data-id="p1"]') && !!document.querySelector('#afDialog [data-id="pb2"]')));
      await closeDialog(pg);
      await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]');
      // Add to program moved off the row and into More (2026-11-25), so the
      // do-not-contact rule is checked where the menu now is.
      const addToIn = async (id) => {
        await openProspectMore(pg, id);
        const has = !!(await pg.$(`#afDialogBody select.af-addto[data-id="${id}"]`));
        await closeDialog(pg);
        return has;
      };
      R.ok('do not contact is listed but never offered to another program', /Dee Nope/.test(shown) && !(await addToIn('pb3')));
      R.ok('somebody on the list by address alone is not offered to another program', /Sue Listed/.test(shown) && !(await addToIn('pb5')));
      R.ok('somebody who may be added is offered the menu in More', await addToIn('pb4'));
      // Somebody on the do-not-contact list is listed, and that is all: no
      // button on the row, so no menu and no way to add them anywhere.
      const supRowBtns = await pg.evaluate(() => {
        const el = [...document.querySelectorAll('#prospectsBody tr, #prospectsBody article')].find((e) => /Sue Listed/.test(e.textContent || ''));
        return [...(el?.querySelectorAll('button') || [])].map((b) => b.textContent.trim());
      });
      R.eq(supRowBtns, [], 'a do-not-contact row offers no buttons at all');
      R.ok('People reads the do-not-contact list in pages', await pg.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_suppressions' && q.range)));
      if (process.env.PEOPLE_SHOT) { await pg.setViewportSize({ width: 1280, height: 1100 }); await (await pg.$('#prospectsBody')).screenshot({ path: process.env.PEOPLE_SHOT }); }
      // Affiliates: one card per person, a block for each program.
      await toClassic(pg, 'affiliates');
      await pg.waitForSelector('#affiliatesBody .af-item--catalog', { timeout: 5000 }).catch(() => {});
      const affName = tables.affiliates[0].display_name;
      const affCards = await pg.$$eval('#affiliatesBody .af-item--catalog', (els, n) => els.filter((e) => (e.querySelector('.af-catalog-name')?.textContent || '').trim() === n).map((e) => e.textContent), affName);
      R.ok('an affiliate in two programs is one card with both programs', affCards.length === 1 && affCards[0].includes('Beta') && affCards[0].includes(tables.affiliate_programs[0].name));
      if (process.env.PEOPLE_SHOT) {
        await (await pg.$('#affiliatesBody')).screenshot({ path: process.env.PEOPLE_SHOT.replace('.png', '-aff.png') });
        await pg.click('#affiliatesBody [data-act="view-set"][data-v="list"]');
        await pg.waitForSelector('#affiliatesBody table.bcn-table', { timeout: 5000 }).catch(() => {});
        await (await pg.$('#affiliatesBody')).screenshot({ path: process.env.PEOPLE_SHOT.replace('.png', '-aff-list.png') });
        await pg.click('#affiliatesBody [data-act="view-set"][data-v="tiles"]');
      }
      await toClassic(pg, 'discovery');
      // Shortlisting a Beta creator in bulk files their message under Beta,
      // in Beta's own words, whatever program the page last used.
      await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="new"]');
      await pg.waitForSelector('#prospectsBody [data-act="prospect-pick"][data-id="pb4"]', { timeout: 5000 }).catch(() => {});
      // Two people from two programs, the other program's ticked last.
      await pg.click('#prospectsBody [data-act="prospect-pick"][data-id="pb4"]').catch(() => {});
      await pg.click('#prospectsBody [data-act="prospect-pick"][data-id="p-nobuy"]').catch(() => {});
      await pg.click('#prospectsBody [data-act="prospect-bulk"][data-s="approved"]').catch(() => {});
      await pg.waitForFunction(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_outreach_drafts' && q._op === 'insert').length >= 2, null, { timeout: 5000 }).catch(() => {});
      const drs = await pg.evaluate(() => window.__QUERIES__.filter((x) => x.table === 'affiliate_outreach_drafts' && x._op === 'insert').map((q) => (Array.isArray(q?.rows) ? q.rows[0] : q?.rows)));
      const dr = drs.find((x) => x?.prospect_id === 'pb4');
      const drA = drs.find((x) => x?.prospect_id === 'p-nobuy');
      R.eq(dr?.program_id, PROGB, 'a Beta creator\'s message is filed under Beta');
      R.ok('and written from Beta\'s own message', /^Beta pitch for Nia New/.test(dr?.subject || ''));
      R.eq(drA?.program_id, PROG, 'and the other program\'s creator under theirs, in the same press');
      // Find creators has no program picker: one list (Blake 2026-11-24).
      await openFind(pg).catch(() => {});
      R.ok('Find creators shows no program picker', !(await pg.$('#prospectsBody [aria-label="Find for"]')) && !(await pg.$('#prospectsBody [data-act="find-pg"]')));
      const nBefore = researchCalls.filter((c) => c.action === 'research').length;
      await pg.click('#prospectsBody [data-act="research-run"]').catch(() => {});
      await pg.waitForFunction(() => /^Searching/.test(document.querySelector('#status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      const rcB = researchCalls.filter((c) => c.action === 'research').slice(nBefore);
      R.ok('Find creators still runs', rcB.length === 1 && [PROG, PROGB].includes(rcB[0].program_id));
      // Add to: their own row in the other program, shortlisted, without that
      // program's decisions or search.
      await pg.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]');
      // The menu is in More now (2026-11-25), one per person, not one open on
      // every row.
      await openProspectMore(pg, 'pb1');
      await pg.waitForSelector('#afDialogBody select.af-addto[data-id="pb1"]', { timeout: 5000 }).catch(() => {});
      const nIns = await pg.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'affiliate_prospects' && q._op === 'insert').length);
      await pg.selectOption('#afDialogBody select.af-addto[data-id="pb1"]', PROG).catch(() => {});
      await pg.waitForFunction((n) => window.__QUERIES__.filter((q) => q.table === 'affiliate_prospects' && q._op === 'insert').length > n, nIns, { timeout: 5000 }).catch(() => {});
      const ins = await pg.evaluate(() => { const q = window.__QUERIES__.filter((x) => x.table === 'affiliate_prospects' && x._op === 'insert').pop(); return Array.isArray(q?.rows) ? q.rows[0] : q?.rows; });
      R.ok('Add makes their own row in that program, shortlisted', ins?.program_id === PROG && ins?.status === 'approved' && ins?.profile_url === 'https://www.youtube.com/@patpool');
      R.ok('without the other program\'s decisions or search', ins && !('affiliate_id' in ins) && !('source_id' in ins) && ins.reviewed_by !== 'someone');
      await closeDialog(pg);
      // The Message queue is every program's; Settings picks one.
      await openPlace(pg, 'comms').catch(() => {});
      R.ok('the Message queue has no program picker', await pg.evaluate(() => document.getElementById('progPick')?.hidden === true));
      await pg.click('#tabs [data-tab="program"]');
      await pg.waitForFunction(() => document.getElementById('progPick')?.hidden === false, null, { timeout: 5000 }).catch(() => {});
      R.ok('Settings picks its program inside the tab', await pg.evaluate(() => document.getElementById('progPick')?.hidden === false));
      // The last button pressed on People was in Beta, so Settings is Beta's.
      R.eq(await pg.evaluate(() => document.querySelector('#progPick [aria-checked="true"]')?.dataset.id), PROGB, 'Settings opens on the program last worked in');
      // People read every page of prospects, not one capped read.
      R.ok('People reads the prospects in pages', await pg.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_prospects' && q.range && !q.filters.some((f) => f.col === 'program_id'))));
      await pg.close();
      // A do-not-contact list that could not be read in full offers nobody
      // to another program.
      const nosup = await suite.open('/v2/affiliates/index.html', pool, { ready, rpc: { can_manage_affiliate_programs: true }, broken: ['affiliate_suppressions'] });
      await toDiscovery(nosup);
      await nosup.click('#prospectsBody [data-act="prospect-filter"][data-f="all"]').catch(() => {});
      await nosup.waitForFunction(() => /Pat Pool/.test(document.getElementById('prospectsBody')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      // Add to program lives in the More menu now, so that is where the
      // unread-list rule has to hold.
      await openProspectMore(nosup, 'pb1');
      R.ok('an unread do-not-contact list offers nobody to another program',
        !(await nosup.$('#prospectsBody select.af-addto')) && !(await nosup.$('#afDialogBody select.af-addto')));
      await closeDialog(nosup);
      await nosup.close();
    }

    // ── Email current affiliates from your own mailbox (20261214230000) ──
    {
      const DEE = '33333333-3333-4333-8333-333333333333';
      const PAUL = '44444444-4444-4444-8444-444444444444';
      const TOM = '55555555-5555-4555-8555-555555555555';
      const aff = (id, name, extra) => ({ id, company_entity_id: CO, program_id: PROG, display_name: name, status: 'active', terms_version_accepted: 2, terms_accepted_at: now, created_at: now, ...extra });
      const amTables = { ...ctTables,
        affiliate_programs: ctTables.affiliate_programs.map((x) => (x.id === PROG ? { ...x, store_url: 'https://brand.invalid' } : x)),
        affiliates: [
          aff(AFF, 'Pat Trails', { contact_email: 'pat@creator.invalid', contact_name: 'Pat Trails' }),
          // Joined by DM: no contact email, the PayPal email from onboarding.
          aff(DEE, 'Dee Social', { contact_email: null }),
          aff(PAUL, 'Paul Paused', { contact_email: 'paul@creator.invalid', status: 'paused' }),
          aff(TOM, 'Tom Ended', { contact_email: 'tom@creator.invalid', status: 'terminated' })],
        affiliate_codes: [
          { id: 'c1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, code: 'PAT10', starts_on: '2026-10-01', ends_on: null, status: 'active', verified_at: now },
          { id: 'c9', company_entity_id: CO, program_id: PROG, affiliate_id: DEE, code: 'DEE10', starts_on: '2026-10-01', ends_on: null, status: 'active', verified_at: now }],
        affiliate_payout_accounts: [{ company_entity_id: CO, affiliate_id: DEE, provider: 'paypal', payout_email: ' Dee@Pay.invalid ' }],
        affiliate_messages: [],
        affiliate_message_templates: [{ id: 't1', company_entity_id: CO, program_id: PROG, subject: 'New drop', body: 'Hi {first_name}, {code} works Friday. {link}', updated_at: now }],
      };
      const SENDER = { status: 200, body: { ok: true, via: 'Gmail', connection_id: 'conn-g', choices: null, blocked: null, senders: [{ connection_id: 'conn-g', label: 'Gmail' }] } };
      const card = (n) => ({ status: 200, body: { ok: true, action: { id: `00000000-0000-4000-8000-0000000000b${n}`, capability: 'send_affiliate_message', via: 'Gmail' } } });
      const done = (n) => ({ status: 200, body: { ok: true, status: 'done', action_id: `00000000-0000-4000-8000-0000000000b${n}`, evidence: `m-${n}`, via: 'Gmail' } });
      const openAm = async (answers, tbl = amTables) => {
        const pg = await suite.open('/v2/affiliates/index.html', tbl, { ready, rpc: ctRpc, edge: { 'silo-action-run': answers } });
        pg.on('pageerror', (e) => errors.push(e.message));
        await closeDialog(pg);
        await openPlace(pg, 'comms');
        await pg.waitForFunction(() => !!document.querySelector('#outreachBody [data-act="comms-tab"][data-k="affiliates"]'), null, { timeout: 5000 });
        await pg.click('#outreachBody [data-act="comms-tab"][data-k="affiliates"]');
        await pg.waitForFunction(() => /Pat Trails/.test(document.getElementById('outreachBody')?.textContent || ''), null, { timeout: 5000 });
        return pg;
      };
      const am = await openAm([SENDER, card(1), done(1), card(2), done(2)]);
      const listText = await text(am, '#outreachBody');
      R.ok('Outreach lists the program’s current affiliates, not an ended one', /Pat Trails/.test(listText) && /Dee Social/.test(listText) && !/Tom Ended/.test(listText));
      R.ok('one who joined by DM shows the PayPal email SILO will write to', /dee@pay\.invalid · PayPal email/.test(listText));
      await am.click('#outreachBody [data-act="am-pick-active"]');
      R.eq(await am.$$eval('#outreachBody [data-act="am-pick"]:checked', (n) => n.map((e) => e.dataset.id).sort()), [AFF, DEE].sort(), 'All active ticks the active ones, not the paused one');
      await am.click('#outreachBody [data-act="am-compose"]');
      await am.waitForSelector('#amCompose', { timeout: 5000 });
      R.ok('the message is written once, from your mailbox', /Gmail/.test(await text(am, '#amCompose')));
      await am.selectOption('#amTpl', 't1');
      await am.waitForFunction(() => document.getElementById('amSubject')?.value === 'New drop', null, { timeout: 3000 });
      await am.waitForFunction(() => /Hi Pat, PAT10 works Friday\. https:\/\/brand\.invalid\/discount\/PAT10/.test(document.querySelector('#amCompose .af-am-preview')?.textContent || ''), null, { timeout: 3000 }).catch(() => {});
      R.ok('a saved message fills in, and the preview is the first person’s own copy', /Hi Pat, PAT10 works Friday\./.test(await text(am, '#amCompose .af-am-preview')));
      await am.click('#amCompose [data-act="am-send"]');
      await am.waitForFunction(() => /Sent 2 of 2/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
      R.has(await am.evaluate(() => document.getElementById('status')?.textContent || ''), 'Sent 2 of 2', 'one press sends each person their own email and says how many went');
      const queued = await am.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'affiliate_messages' && q.rows).flatMap((q) => q.rows));
      R.eq(queued.map((r) => r.recipient_email).sort(), ['dee@pay.invalid', 'pat@creator.invalid'], 'one row per person, to the address SILO holds (the PayPal email for the DM joiner)');
      R.ok('each body is that person’s own, filled in', queued.some((r) => /Hi Dee, DEE10 works Friday/.test(r.body)) && queued.some((r) => /Hi Pat, PAT10/.test(r.body)));
      R.ok('one press, one group', new Set(queued.map((r) => r.send_group)).size === 1);
      const calls = await am.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run').map((c) => c.body));
      R.ok('each is a send_affiliate_message card from the mailbox shown, then run', calls.filter((b) => b.capability === 'send_affiliate_message' && b.inputs?.connection_id === 'conn-g').length === 2 && calls.filter((b) => b.action_id).length === 2);
      await am.close();

      // A refused card stops the run, and what is left waits as Send the rest.
      const left = await openAm([SENDER, { status: 409, body: { error: 'Ask SILO actions are not enabled for this workspace.' } }], { ...amTables,
        affiliate_messages: [{ id: 'q1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, send_group: 'g0', recipient_email: 'pat@creator.invalid', subject: 's', body: 'b', state: 'queued', created_by: 'test-user', created_at: now }] });
      R.ok('rows a closed tab left behind wait as Send the rest', !!(await left.$('#amRest [data-act="am-rest"]')));
      R.ok('with one mailbox, Send the rest names the mailbox it sends from', /Send the rest 1 from Gmail/.test(await text(left, '#amRest [data-act="am-rest"]')));
      await left.click('#amRest [data-act="am-rest"]');
      await left.waitForFunction(() => /not sent yet/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.has(await left.evaluate(() => document.getElementById('status')?.textContent || ''), 'not enabled', 'a refusal stops the run and says why');
      await left.close();

      const Q1 = { id: 'q1', company_entity_id: CO, program_id: PROG, affiliate_id: AFF, send_group: 'g0', recipient_email: 'pat@creator.invalid', subject: 's', body: 'b', state: 'queued', created_by: 'test-user', created_at: now };
      const draftCalls = (pg) => pg.evaluate(() => window.__EDGE_CALLS__.filter((c) => c.name === 'silo-action-run' && c.body?.mode === 'draft').map((c) => c.body));
      const stText = (pg) => pg.evaluate(() => document.getElementById('status')?.textContent || '');

      // Two mailboxes: the rest go from the one chosen now, never a default.
      const TWO = { status: 200, body: { ok: true, via: 'Gmail A', connection_id: 'conn-a', choices: null, blocked: null, senders: [{ connection_id: 'conn-a', label: 'Gmail A' }, { connection_id: 'conn-b', label: 'Gmail B' }] } };
      const two = await openAm([TWO, card(3), done(3)], { ...amTables, affiliate_messages: [Q1] });
      R.ok('with two mailboxes, Send the rest asks which one', !!(await two.$('#amRest #amRestFrom')));
      await two.click('#amRest [data-act="am-rest"]');
      await two.waitForFunction(() => /Choose which mailbox/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('and sends nothing until one is chosen', /Choose which mailbox/.test(await stText(two)) && (await draftCalls(two)).length === 0);
      await two.waitForSelector('#amRest #amRestFrom', { timeout: 5000 }).catch(() => {});
      await two.selectOption('#amRest #amRestFrom', 'conn-b').catch(() => {});
      await two.click('#amRest [data-act="am-rest"]');
      await two.waitForFunction(() => /Sent 1 of 1/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
      R.ok('the rest go from the mailbox chosen', (await draftCalls(two)).map((b) => b.inputs?.connection_id).join() === 'conn-b');
      await two.close();

      // Rows still waiting: a new send is refused rather than queue them twice.
      const compose = async (pg) => {
        await pg.click('#outreachBody [data-act="am-pick-active"]');
        await pg.click('#outreachBody [data-act="am-compose"]');
        await pg.waitForSelector('#amCompose', { timeout: 5000 });
        await pg.selectOption('#amTpl', 't1');
        await pg.waitForSelector('#amCompose [data-act="am-send"]', { timeout: 3000 }).catch(() => {});
      };
      const dup = await openAm([SENDER], { ...amTables, affiliate_messages: [Q1] });
      await compose(dup);
      await dup.click('#amCompose [data-act="am-send"]').catch(() => {});
      await dup.waitForFunction(() => /still waiting/.test(document.getElementById('status')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('a new send waits for the earlier one to be sent or discarded', /still waiting/.test(await stText(dup))
        && !(await dup.evaluate(() => window.__QUERIES__.some((q) => q.table === 'affiliate_messages' && q._op === 'insert'))));
      await dup.close();

      // A queue write that fails takes this press's rows back out.
      const fw = await openAm([SENDER]);
      await compose(fw);
      await fw.evaluate(() => { window.__FAIL_WRITES__ = [{ table: 'affiliate_messages', code: '57014', times: 1 }]; });
      await fw.click('#amCompose [data-act="am-send"]').catch(() => {});
      await fw.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'affiliate_messages' && q._op === 'delete'), null, { timeout: 5000 }).catch(() => {});
      const fwq = await fw.evaluate(() => {
        const ins = window.__QUERIES__.find((q) => q.table === 'affiliate_messages' && q._op === 'insert');
        const del = window.__QUERIES__.find((q) => q.table === 'affiliate_messages' && q._op === 'delete');
        return { group: (Array.isArray(ins?.rows) ? ins.rows[0] : ins?.rows)?.send_group, del: del?.filters || [] };
      });
      R.ok('a failed queue write removes what that press queued', !!fwq.group && fwq.del.some((f) => f.col === 'send_group' && f.val === fwq.group) && fwq.del.some((f) => f.col === 'state' && f.val === 'queued'));
      R.ok('and sends nothing', (await draftCalls(fw)).length === 0);
      await fw.close();

      // People: Email sits beside Pause and Resume.
      const ppl = await suite.open('/v2/affiliates/index.html', amTables, { ready, rpc: ctRpc, edge: { 'silo-action-run': [SENDER] } });
      ppl.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(ppl);
      await toClassic(ppl, 'affiliates').catch(() => {});
      await ppl.waitForSelector(`#affiliatesBody [data-act="aff-pick"][data-id="${AFF}"]`, { timeout: 5000 });
      await ppl.click(`#affiliatesBody [data-act="aff-pick"][data-id="${AFF}"]`);
      R.ok('People offers Email for the picked affiliates', !!(await ppl.$('#affiliatesBody [data-act="aff-email"]')));
      await ppl.click('#affiliatesBody [data-act="aff-email"]');
      await ppl.waitForSelector('#amCompose', { timeout: 5000 }).catch(() => {});
      R.ok('and it opens the composer on Outreach with them in it', /Email 1 affiliate/.test(await text(ppl, '#outreachBody')));
      await ppl.close();

      // Import reps: an empty code cell lists the store's codes on focus.
      const imp = await suite.open('/v2/affiliates/index.html', amTables, { ready, rpc: ctRpc, edge: { 'silo-action-run': [SENDER],
        'affiliate-invite': [{ status: 200, body: { status: 'ok', codes: [{ code: 'SPRING20', basic: true, discount_percent: 20, taken_by: null }], next: null } }] } });
      imp.on('pageerror', (e) => errors.push(e.message));
      await closeDialog(imp);
      await toClassic(imp, 'affiliates').catch(() => {});
      await imp.click('[data-act="rep-import-open"]');
      await imp.waitForSelector('#impCode0', { timeout: 5000 });
      await imp.focus('#impCode0');
      await imp.waitForFunction(() => /SPRING20/.test(document.getElementById('impSug0')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      R.ok('an empty code cell lists the store’s codes without typing', /SPRING20/.test(await imp.evaluate(() => document.getElementById('impSug0')?.textContent || '')));
      R.ok('by asking for the newest, not a guessed name', await imp.evaluate(() => window.__EDGE_CALLS__.some((c) => c.name === 'affiliate-invite' && c.body?.action === 'list_shopify_codes' && !c.body.q)));
      await imp.close();
    }

    // A tab pressed while the first read is still out: the first read is
    // then replaced by the tab's own, and the page must not draw a tab from
    // data it never had ("Cannot read properties of undefined (reading
    // 'batches')", seen on production 2026-12-14).
    {
      const early = await suite.open('/v2/affiliates/index.html', tables, {
        landing: 'raw', ready: () => !!document.querySelector('#tabs [data-tab="share"]'),
        rpc: { can_manage_affiliate_programs: true,
          // The first read lands at 1.2s, the tab's own at 3s.
          affiliate_payout_block_suggestions: () => { window.__BLK_N__ = (window.__BLK_N__ || 0) + 1; return { __delay: window.__BLK_N__ === 1 ? 1200 : 3000, rows: [] }; } } });
      const earlyErrors = [];
      early.on('pageerror', (e) => earlyErrors.push(e.message));
      // Settings reads one program, so passing through it starts the reads again.
      await early.click('#tabs [data-tab="program"]').catch(() => {});
      await early.click('#tabs [data-tab="comms"]').catch(() => {});
      await early.waitForFunction(() => /[a-z]/i.test(document.getElementById('outreachBody')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
      await early.waitForTimeout(300);
      const st = await early.evaluate(() => { const s = document.getElementById('status'); return s && !s.hidden ? s.textContent : ''; });
      R.ok('a tab pressed before the first read lands shows no error', !/Cannot read|undefined/.test(st) && !earlyErrors.length);
      R.ok('and that tab draws once its read lands', /[a-z]/i.test(await text(early, '#outreachBody')));
      await early.close();
    }
    ran.push(10); }
    }

    R.eq(ran, order, 'every part of the flow ran, once');
    R.eq(errors, [], 'no page errors on any affiliate page');
    R.ok('the whole flow ran to the end', true);
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
