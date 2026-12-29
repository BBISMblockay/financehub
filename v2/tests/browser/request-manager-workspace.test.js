'use strict';
const assert = require('node:assert/strict');
const { startSuite, fakeSupabaseScript } = require('../lib/harness');

(async () => {
  const suite = await startSuite({ secureContext: true });
  let passed = 0;
  const check = async (name, fn) => { await fn(); console.log(`  PASS ${name}`); passed++; };
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: `request-${i}`, effective_vendor_name: ['Northline Supply', 'Harbor Freight', 'Alex Morgan'][i] || `Supplier ${i}`,
    request_type: 'invoice_vendor_payment', workflow_status: 'new', priority: 'normal', completed: false,
    amount_due: 3480 + i, submitted_at: '2026-09-25T12:00:00Z', due_date: '2026-09-29',
    invoice_number: `INV-${i}`, internal_po_number: `PO-${i}`, requester_email: 'requester@example.test',
    notes_comments: 'Deposit for the autumn order.', assigned_to: null,
  }));
  const files = [
    { id: 'file-a', payment_request_id: 'request-0', file_path: 'request-0/submitted/invoice.pdf', file_name: 'Invoice.pdf', mime_type: 'application/pdf' },
    { id: 'file-b', payment_request_id: 'request-1', file_path: 'request-1/submitted/photo.png', file_name: 'Receipt.png', mime_type: 'image/png' },
    { id: 'file-c', payment_request_id: 'request-0', file_path: 'request-0/submitted/sheet.xlsx', file_name: 'Costs.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    { id: 'file-d', payment_request_id: 'request-3', file_url: 'https://external.example.test/invoice.pdf', file_name: 'Legacy.pdf', mime_type: 'application/pdf', legacy: true },
    { id: 'file-preview', payment_request_id: 'request-0', file_path: 'request-0/submitted/sample.png', file_name: 'Sample invoice.png', mime_type: 'image/png', sort_order: 10000 },
    // mime_type is written at upload and nothing validates it. This row claims
    // to be a png and its bytes are a pdf -- the preview must believe the bytes.
    { id: 'file-mislabelled', payment_request_id: 'request-5', file_path: 'request-5/submitted/mislabelled.bin', file_name: 'Scan.pdf', mime_type: 'image/png' },
    // And this one claims to be a pdf while its bytes are html: it must not be embedded.
    { id: 'file-html', payment_request_id: 'request-4', file_path: 'request-4/submitted/trap.pdf', file_name: 'Trap.pdf', mime_type: 'application/pdf' },
    // A pdf whose stored type says spreadsheet while its name says .pdf.
    { id: 'file-skipclash', payment_request_id: 'request-6', file_path: 'request-6/submitted/claimed.xlsx', file_name: 'Statement.pdf',
      mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    // And the case that killed #1528's skip list: a pdf saved as invoice.csv.
    // The browser reads mime_type off the NAME, so type and extension agree --
    // for the same wrong reason. Neither may veto the preview. (Review of #1529.)
    { id: 'file-csvname', payment_request_id: 'request-7', file_path: 'request-7/submitted/wrongname.csv', file_name: 'Invoice.csv',
      mime_type: 'text/csv' },
  ];
  const fixture = {
    profiles: [{ id: 'test-user', name: 'Test Owner', email: 'owner@example.test', role: 'owner', department: 'exec', is_active: true }],
    payment_requests_v: rows, payment_requests: rows, payment_request_files: files,
    payment_request_activity_v: [{ id:'activity-1', payment_request_id:'request-0', activity_type:'submitted', message:'Request submitted', created_at:'2026-09-25T12:00:00Z' }],
  };
  try {
    const fixturePath = (name) => require('node:path').join(__dirname, '../fixtures/', name);
    await suite.context.route('https://files.example.test/**/sample.png', route => route.fulfill({contentType:'image/png',path:fixturePath('request-invoice.png')}));
    // A real pdf, so the suite proves that a PDF renders -- the previous
    // fixture let the catch-all serve an empty body and still counted an
    // iframe, which is exactly how 707 unrenderable pdfs went unnoticed.
    await suite.context.route('https://files.example.test/**/invoice.pdf', route => route.fulfill({contentType:'application/pdf',path:fixturePath('request-invoice.pdf')}));
    await suite.context.route('https://files.example.test/**/claimed.xlsx', route => route.fulfill({contentType:'application/octet-stream',path:fixturePath('request-invoice.pdf')}));
    await suite.context.route('https://files.example.test/**/wrongname.csv', route => route.fulfill({contentType:'text/csv',path:fixturePath('request-invoice.pdf')}));
    await suite.context.route('https://files.example.test/**/mislabelled.bin', route => route.fulfill({contentType:'application/octet-stream',path:fixturePath('request-invoice.pdf')}));
    await suite.context.route('https://files.example.test/**/trap.pdf', route => route.fulfill({contentType:'application/pdf',body:'<html><script>window.__TRAP__=1<\/script></html>'}));
    // Signed URLs are fixture-only. A controllable promise exercises the actual
    // integrated renderer's late-success/late-error path; no private data fetched.
    await suite.context.route('**/cdn.jsdelivr.net/**supabase**', route => route.fulfill({ contentType:'text/javascript', body: fakeSupabaseScript().replace(
      'list: function ()',
      `createSignedUrl: function (path, expiry) {
        (window.__SIGNED__ = window.__SIGNED__ || []).push({path, expiry});
        if (window.__HOLD_PREVIEW__) return new Promise(function(resolve) { window.__RELEASE_PREVIEW__ = resolve; });
        if (window.__FAIL_PREVIEW__) return Promise.resolve({error:{message:'fixture denied'}});
        return Promise.resolve({data:{signedUrl:'https://files.example.test/'+path}});
      }, list: function ()`
    ) }));
    const page = await suite.open('/v2/request_manager.html', fixture, { ready: () => document.getElementById('rowCount')?.textContent === '12' });
    await page.addStyleTag({content:'*, *::before, *::after { transition: none !important; animation: none !important; }'});
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    await check('compact queue and hidden bulk controls until selected', async () => {
      assert.equal(await page.locator('#bulkActionBar').isVisible(), false);
      assert.equal(await page.locator('#requestFilters').isVisible(), false);
      assert.equal(await page.locator('#workbenchDrawer').isVisible(), false);
      assert((await page.locator('.rm-day-item').first().boundingBox()).height < 95);
    });
    await check('selection and open request are independent; mixed select-all state', async () => {
      await page.getByRole('button', {name:'Review Northline Supply',exact:true}).click();
      await page.getByRole('checkbox', {name:'Select Harbor Freight',exact:true}).check();
      assert.equal(await page.locator('#drawerTitle').textContent(), 'Northline Supply');
      assert.equal(await page.locator('#selectAllCheckbox').evaluate(el=>el.indeterminate), true);
      assert.equal(await page.locator('#bulkForwardMelioBtn').textContent(),'Forward selected (1)');
      await page.locator('#documentPreview iframe').waitFor();
      assert.equal(await page.locator('#documentPreview iframe').count(), 1);
    });
    await check('bulk includes hidden selections with explicit count; clearing respects current view', async () => {
      await page.locator('#searchInput').fill('Northline');
      assert.match(await page.locator('#bulkSelectedCount').textContent(), /1 outside filter/);
      await page.locator('#selectAllCheckbox').check();
      assert.match(await page.locator('#bulkSelectedCount').textContent(), /^2/);
      await page.locator('#selectAllCheckbox').uncheck();
      assert.match(await page.locator('#bulkSelectedCount').textContent(), /^1/);
      await page.locator('#searchInput').fill('');
    });
    await check('Reports and Activity use original report and history surfaces', async () => {
      await page.locator('#tabReportingBtn').click();
      assert.equal(await page.locator('#viewReporting').isVisible(), true);
      assert.equal(await page.locator('#kpiRequests').textContent(), '12');
      assert.equal(await page.locator('#workbenchDrawer').isVisible(), false);
      await page.locator('#tabActivityBtn').click();
      assert.match(await page.locator('#activityFeed').textContent(), /Request submitted/);
      await page.locator('#tabRequestsBtn').click();
      assert.equal(await page.locator('#drawerTitle').textContent(), 'Northline Supply');
    });
    await check('filter disclosure and empty queue keep open details separate', async () => {
      await page.locator('#toggleFiltersBtn').click();
      assert.equal(await page.locator('#requestFilters').isVisible(), true);
      await page.locator('#typeFilter').selectOption('customer_refund');
      assert.match(await page.locator('#queueDayView').textContent(), /No requests match/);
      assert.equal(await page.locator('#drawerTitle').textContent(), 'Northline Supply');
      await page.locator('#clearFiltersBtn').click();
      await page.locator('#toggleFiltersBtn').click();
    });
    await check('dirty editor refuses a different request; no write on open or selection', async () => {
      await page.locator('#fAmountDue').fill('999');
      page.once('dialog', dialog=>dialog.dismiss());
      await page.getByRole('button',{name:'Review Harbor Freight',exact:true}).click();
      assert.equal(await page.locator('#drawerTitle').textContent(),'Northline Supply');
      assert.equal(await page.locator('#fAmountDue').inputValue(),'999');
      page.once('dialog', dialog=>dialog.accept());
      await page.getByRole('button',{name:'Review Harbor Freight',exact:true}).click();
      assert.equal(await page.locator('#drawerTitle').textContent(),'Harbor Freight');
      assert.equal(await page.evaluate(()=>window.__QUERIES__.filter(q=>['insert','update','delete'].includes(q._op)).length),0);
    });
    await check('late document resolution never replaces a different request', async () => {
      await page.evaluate(()=>{ window.__HOLD_PREVIEW__=true; });
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      await page.evaluate(()=>{ window.__HOLD_PREVIEW__=false; });
      await page.getByRole('button',{name:'Review Alex Morgan',exact:true}).click();
      await page.evaluate(()=>window.__RELEASE_PREVIEW__({data:{signedUrl:'https://files.example.test/stale.pdf'}}));
      assert.equal(await page.locator('#documentPreview iframe').count(),0);
      assert.match(await page.locator('#documentPreview').textContent(), /No attachment/);
    });
    await check('unsupported and external files stay explicit Open original, never embedded', async () => {
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      await page.locator('#previewFileSelect').selectOption('1');
      // A spreadsheet is fetched like anything else; its bytes are what refuse it.
      await page.waitForFunction(()=>/Preview unavailable/.test(document.getElementById('documentPreview').textContent));
      assert.equal(await page.locator('#documentPreview iframe').count(),0);
      // An external (jotform) url is never fetched or signed at all.
      await page.getByRole('button',{name:'Review Supplier 3',exact:true}).click();
      assert.match(await page.locator('#documentPreview').textContent(), /Preview unavailable/);
    });
    /* ── the preview, which was broken for every pdf on production ────────
     * The iframe used to carry sandbox="allow-scripts allow-same-origin", and
     * Chromium will not run its pdf viewer in a sandboxed frame, so all 707
     * pdfs rendered as a broken-plugin icon while the 141 images worked. These
     * four checks pin the replacement: the bytes decide the type, the blob is
     * built with that type, and nothing that is not a document is embedded. */
    await check('a pdf renders, from its own bytes, in a frame the browser will paint', async () => {
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      await page.locator('#previewFileSelect').selectOption({label:'Invoice.pdf'});
      const frame = page.locator('#documentPreview iframe');
      await frame.waitFor();
      // A sandboxed frame is what blocked the viewer; it must not come back.
      assert.equal(await frame.evaluate(el=>el.hasAttribute('sandbox')), false);
      // A blob: src is what makes dropping the sandbox safe -- the blob carries
      // the type we sniffed, so it can never be parsed as a document.
      assert.match(await frame.evaluate(el=>el.src), /^blob:/);
      assert.equal(await frame.evaluate(el=>el.src.startsWith('blob:')&&document.querySelectorAll('#documentPreview img').length===0), true);
    });
    await check('the bytes decide the type, not the stored mime_type', async () => {
      await page.getByRole('button',{name:'Review Supplier 5',exact:true}).click();
      // The row says image/png. The bytes say %PDF, so it must render as a pdf.
      await page.locator('#documentPreview iframe').waitFor();
      assert.equal(await page.locator('#documentPreview img').count(), 0);
    });
    await check('a file whose bytes are html is refused, whatever its row claims', async () => {
      await page.getByRole('button',{name:'Review Supplier 4',exact:true}).click();
      await page.waitForFunction(()=>/Preview unavailable/.test(document.getElementById('documentPreview').textContent));
      assert.equal(await page.locator('#documentPreview iframe').count(), 0);
      assert.equal(await page.evaluate(()=>window.__TRAP__ === undefined), true);
    });
    /* ── the three panes ──────────────────────────────────────────────────
     * Blake: "little tough on 3 windows". At 1440 the columns measured
     * 309 / 348 / 503 and the middle one ran a TWO-column field grid inside
     * 348px, so each field had 156px and the longer values were ellipsised. */
    await check('at 1440 the open request reads in one column, not two cramped ones', async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      const grid = page.locator('#workbenchDrawer .field-grid').first();
      const cols = (await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns)).trim().split(/\s+/);
      assert.equal(cols.length, 1, 'the field grid must be a single column at this width');
      assert.ok(parseFloat(cols[0]) > 300, `a field had ${cols[0]}, which is the cramped two-column case`);
      // The document keeps its room: this is a rebalance, not a takeover.
      assert.ok(await page.locator('#documentPane').evaluate(el => el.getBoundingClientRect().width) > 420);
    });
    await check('the stored type never vetoes a preview -- only the bytes decide', async () => {
      // Stored type says spreadsheet, name says .pdf: the bytes are a pdf.
      await page.getByRole('button',{name:'Review Supplier 6',exact:true}).click();
      await page.locator('#documentPreview iframe').waitFor();
      // Type AND name both say csv, and both are wrong: still a pdf.
      await page.getByRole('button',{name:'Review Supplier 7',exact:true}).click();
      await page.locator('#documentPreview iframe').waitFor();
      assert.match(await page.locator('#documentPreview iframe').getAttribute('src'), /^blob:/);
      // A real spreadsheet is fetched like everything else and refused on its bytes.
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      await page.locator('#previewFileSelect').selectOption({label:'Costs.xlsx'});
      await page.waitForFunction(()=>/Preview unavailable/.test(document.getElementById('documentPreview').textContent));
      assert.ok(await page.evaluate(()=>(window.__SIGNED__||[]).some(s=>/sheet\.xlsx$/.test(s.path))));
    });
    await check('the page does not explain itself', async () => {
      const text = await page.locator('.rm-page-head').textContent();
      assert.doesNotMatch(text, /close at hand/);
      assert.doesNotMatch(await page.locator('#statusText').textContent(), /requests available/);
      // Leave a DIFFERENT request open: openDrawer() returns early for the row
      // that is already current, so the next check's click would be a no-op.
      await page.getByRole('button',{name:'Review Harbor Freight',exact:true}).click();
    });
    await check('signed URL failure is visible and reload recovers', async () => {
      await page.evaluate(()=>{window.__FAIL_PREVIEW__=true;});
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
      await page.waitForFunction(()=>document.getElementById('documentPreview').textContent.includes('could not load'));
      await page.evaluate(()=>{window.__FAIL_PREVIEW__=false;});
      await page.locator('#previewRetryBtn').click();
      await page.locator('#documentPreview iframe').waitFor({timeout:8000});
      assert.equal(await page.evaluate(()=>window.__SIGNED__.at(-1).expiry),600);
    });
    await check('bulk forward retains exact selected IDs and original edge function path', async () => {
      await page.locator('#bulkForwardMelioBtn').click();
      await page.waitForFunction(()=>document.getElementById('bulkActionBar').hidden);
      assert.deepEqual(await page.evaluate(()=>window.__INVOKES__.filter(x=>x.name==='payment-request-forward-melio').map(x=>x.body.payment_request_id)), ['request-1']);
      assert.equal(await page.locator('#drawerTitle').textContent(),'Northline Supply');
    });
    await check('processing and uploads remain reachable', async () => {
      await page.getByRole('button',{name:'Processing',exact:true}).click();
      for (const id of ['fWorkflowStatus','fAssignedTo','fPaymentType','fCompleted','fInternalNotes']) assert.equal(await page.locator('#'+id).isVisible(),true);
      await page.getByText('Documents, forwarding & payment proof',{exact:true}).click();
      assert.equal(await page.locator('#forwardMelioBtn').isVisible(),true);
      assert.equal(await page.locator('#confirmationFileInput').isVisible(),true);
      assert.equal(await page.locator('#submittedFileInput').isVisible(),true);
      await page.getByRole('button',{name:'Details',exact:true}).click();
    });
    await check('explicit Save writes the edited amount and records its change', async () => {
      await page.locator('#fAmountDue').fill('3510.25');
      await page.locator('#saveDrawerBtn').click();
      await page.waitForFunction(()=>!document.getElementById('saveDrawerBtn').disabled);
      const updates = await page.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='payment_requests' && q._op==='update'));
      assert.equal(updates.at(-1).patch.amount_due,3510.25);
      assert.equal(await page.evaluate(()=>window.__QUERIES__.some(q=>q._op==='insert' && q.rows?.activity_type==='amount_changed')),true);
    });
    await check('bulk edits cannot overwrite or silently discard the open draft', async () => {
      await page.getByRole('checkbox',{name:'Select Northline Supply',exact:true}).check();
      await page.locator('.rm-bulk-more summary').click();
      await page.locator('#bulkStatusSelect').selectOption('needs_info');
      await page.locator('#fAmountDue').fill('888');
      const before = await page.evaluate(()=>window.__QUERIES__.filter(q=>q._op==='update').length);
      page.once('dialog', d=>d.dismiss());
      await page.locator('#bulkApplyStatusBtn').click();
      assert.equal(await page.evaluate(()=>window.__QUERIES__.filter(q=>q._op==='update').length),before);
      assert.equal(await page.locator('#fAmountDue').inputValue(),'888');
      page.once('dialog', d=>d.accept());
      await page.locator('#bulkApplyStatusBtn').click();
      await page.waitForFunction(()=>document.getElementById('bulkActionBar').hidden);
      assert.equal(await page.locator('#workbenchDrawer').isVisible(),false);
      assert.equal(await page.evaluate(()=>window.__QUERIES__.filter(q=>q._op==='update').at(-1).patch.workflow_status),'needs_info');
      await page.getByRole('button',{name:'Review Northline Supply',exact:true}).click();
    });
    await page.locator('#toastWrap').evaluate(el=>el.replaceChildren());
    for (const width of [1440, 1100, 768, 390]) {
      await check(`responsive layout at ${width}px, both themes`, async () => {
        await page.setViewportSize({width,height:900});
        for (const theme of ['light','dark']) {
          await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
          assert.equal(await page.locator('.queue-card:not(.active)').first().evaluate(el=>getComputedStyle(el).color === getComputedStyle(document.body).color || getComputedStyle(el).color !== 'rgb(0, 0, 0)'),true);
          const shape=await page.locator('#workbenchDrawer').boundingBox();
          assert(shape.width <= width);
          assert.equal(await page.locator('#documentPane').isVisible(),true);
          if (process.env.RM_SCREENSHOT && ((width===390 && theme==='light') || (width===1440 && theme==='dark'))) {
            await page.screenshot({path:process.env.RM_SCREENSHOT.replace(/\.png$/, `-${width}-${theme}.png`),fullPage:true,animations:'disabled'});
          }
        }
      });
    }
    await check('secondary queues remain reachable and disclose the active queue', async () => {
      await page.locator('.rm-queue-more summary').click();
      await page.locator('[data-queue=all]').click();
      assert.match(await page.locator('.rm-queue-more summary').textContent(),/All/);
      await page.locator('[data-queue=open]').click();
      assert.equal(await page.locator('#fEffectiveVendor').evaluate(el=>el.tagName),'DIV');
      assert.equal(await page.locator('#fEffectiveVendor').textContent(),'Northline Supply');
      assert.notEqual(await page.locator('#markPaidBtn').evaluate(el=>getComputedStyle(el).backgroundColor),await page.locator('#saveDrawerBtn').evaluate(el=>getComputedStyle(el).backgroundColor));
    });
    await check('real sample invoice image renders inside the document pane', async () => {
      await page.locator('#previewFileSelect').selectOption({label:'Sample invoice.png'});
      await page.waitForFunction(()=>document.querySelector('#documentPreview img')?.naturalWidth===800);
    });
    await page.setViewportSize({width:1600,height:1000});
    await page.evaluate(()=>document.documentElement.setAttribute('data-theme','light'));
    await page.locator('.rm-document-tools').evaluate(el=>{el.open=false;});
    if (process.env.RM_SCREENSHOT) await page.screenshot({path:process.env.RM_SCREENSHOT,fullPage:true,animations:'disabled'});
    await check('Escape closes detail and returns focus to its queue row', async () => {
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#workbenchDrawer').isVisible(),false);
      assert.equal(await page.locator('#documentPane').isVisible(),false);
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Review Northline Supply');
      assert.equal(await page.locator('#documentPreview iframe').count(),0);
    });
    assert.deepEqual(errors,[]);
    // SILO's "Open work" report links every payment request here by id.
    await check('?request=<id> opens that request; an id this person cannot see says so', async () => {
      const linked = await suite.open('/v2/request_manager.html?request=request-1', fixture, { ready: () => document.getElementById('rowCount')?.textContent === '12' });
      await linked.waitForFunction(() => document.getElementById('drawerTitle')?.textContent === 'Harbor Freight');
      assert.equal(await linked.locator('#workbenchDrawer').isVisible(), true);
      const missing = await suite.open('/v2/request_manager.html?request=not-here', fixture, { ready: () => document.getElementById('rowCount')?.textContent === '12' });
      await missing.waitForFunction(() => /not available to you/.test(document.getElementById('statusText')?.textContent || ''));
      assert.equal(await missing.locator('#workbenchDrawer').isVisible(), false);
    });
    // A notice about a request goes to the person who raised it, in any department.
    await check('outside finance, a link to your own request opens it alone, to read', async () => {
      const mine = rows.map((r, i) => ({ ...r, created_by: i === 1 || i === 2 ? 'test-user' : 'someone-else', internal_notes: 'finance only' }));
      const world = { ...fixture, profiles: [{ ...fixture.profiles[0], role: 'member', department: 'marketing' }], payment_requests_v: mine, payment_requests: mine,
        payment_request_files: ['request-1', 'request-2'].map((id) => ({ id: 'file-' + id, payment_request_id: id, file_name: id + '.txt', file_path: id + '/a.txt', sort_order: 1 })) };
      const own = await suite.open('/v2/request_manager.html?request=request-1', world, { ready: () => document.getElementById('drawerTitle')?.textContent === 'Harbor Freight' });
      assert.match(own.url(), /request_manager\.html\?request=request-1$/);
      assert.equal(await own.evaluate(() => document.getElementById('rowCount').textContent), '1', 'no other request is loaded');
      // They raised request-2 as well: it is not what the link is to, so nothing of it is read.
      const reads = await own.evaluate(() => window.__QUERIES__.filter((q) => q._op === 'select' && /^payment_request/.test(q.table)).map((q) => ({ table: q.table, columns: q.columns, filters: JSON.stringify(q.filters) })));
      assert.deepEqual([...new Set(reads.map((q) => q.table))].sort(), ['payment_request_files', 'payment_requests', 'payment_requests_v'], 'no activity is read');
      for (const q of reads) {
        assert.ok(q.filters.includes('"request-1"'), `${q.table} is read for this request alone: ${q.filters}`);
        assert.ok(!/\*|internal_notes|payment_detail|assigned_to|melio/.test(q.columns), `${q.table}: ${q.columns}`);
      }
      assert.match(await own.locator('#documentPane').innerText(), /request-1\.txt/);
      assert.ok(!(await own.content()).includes('finance only'));
      for (const sel of ['.rm-queue-pane', '#requestTabs', '.rm-search-toolbar', '#summaryCards', '#saveDrawerBtn', '#markPaidBtn', '#forwardMelioBtn', '[data-detail-tab="processing"]', '#fInternalNotes', '#closeDrawerBtn'])
        assert.equal(await own.locator(sel).first().isVisible(), false, sel);
      assert.equal(await own.locator('#fAmountDue').evaluate((e) => e.readOnly), true);
      assert.equal(await own.locator('#drawerStatusRow').isVisible(), true);
      await own.keyboard.press('Escape');
      assert.equal(await own.locator('#workbenchDrawer').isVisible(), true, 'there is no queue to go back to');
      await own.close();
      for (const url of ['/v2/request_manager.html?request=request-0', '/v2/request_manager.html']) {
        const away = await suite.open(url, world, { ready: () => /finance\.html/.test(location.pathname) });
        assert.match(away.url(), /\/v2\/finance\.html/, url);
        await away.close();
      }
    });
    console.log(`${passed} Request Manager checks passed`);
  } finally { await suite.close(); }
})().catch(err=>{ console.error(err); process.exit(1); });
