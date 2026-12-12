/* Today -- ONE JOB, answered before you got here, with its evidence openable.
 *
 * WHY THIS REPLACED THE SUITE TABS. Blake, 2026-12-11: "This page looks like
 * just suite department lists." The tabs were the failure, not the contents:
 * the whole premise of v4 is that you should not have to decide whether "can
 * we still run the next launch?" is a Marketing, Buying or Finance question --
 * it is all three -- and a tab strip makes you decide that before you read
 * anything. So this page asks one question, answers it with a decision and a
 * trade-off, and numbers the evidence underneath.
 *
 * WHY IT MOVES. Blake again, on the first build of that: "mock up from
 * artifact looks more sound than our current today page. we need it to look
 * more aligned to artifact and have the agentic-ness." Four things here are
 * that, and all four are honest about what they know:
 *   1. Each check draws the moment it answers, so the trace strip fills in
 *      front of you instead of the page appearing finished at once.
 *   2. The read clock is live and keeps counting, because a board that cannot
 *      say when it last looked is a board you have to take on trust.
 *   3. WHAT MOVED SINCE YOU LAST LOOKED is real: this browser remembers the
 *      answer each check gave, per workspace, and a check whose answer is no
 *      longer the same is lit. It is the end of the thing v4 exists to kill --
 *      a page that reads identically every morning. It is a per-browser
 *      memory, so it says "since you last looked", never "since yesterday".
 *   4. It looks again by itself while you have it open, and never while the
 *      tab is in the background.
 *
 * WHERE EVERY WORD COMES FROM. public.silo_board_jobs (the question) and
 * public.silo_board_blocks (the decision, the evidence, what moved, the
 * follow-ups), public.silo_board_areas (what coverage is measured over),
 * migrations 20261211200000, 20261211230000, 20261212020000 (the `link` rows
 * the ring is drawn from) and 20261212080000 (the audience, the second loop
 * and the coverage lens). One declared
 * SELECT per block, written only by a migration, run here through
 * `chat_run_readonly_query` (SECURITY INVOKER, SELECT-only), so RLS is the
 * tenant boundary exactly as on every other page and the page costs no model
 * call at all. Nothing here is generated, and nothing writes.
 *
 * WHO IT IS FOR, AND WHY THAT IS NOT A PERSON. Blake, 2026-12-12: "Should be
 * owner executive cant just be one person?" So the switcher names an
 * AUDIENCE -- owner, executive -- and each audience is one loop. It is a VIEW
 * and never a permission: every block still runs through
 * chat_run_readonly_query as whoever opened the page, so switching audience
 * cannot show one extra row, and a check an audience cannot read comes back
 * empty on its loop exactly as it would anywhere else. A person's name
 * appears on this page only where a record names them.
 *
 * WHAT IS WATCHED. Blake, same night: "Def cool how to ensure all be
 * captured." A second view lists every AREA of the business with how many
 * checks watch it, how many of those a hand-off names, and how often somebody
 * asked about it -- so the page can say where it is blind rather than leaving
 * a reader to infer coverage from the checks that happen to exist.
 *
 * WHAT IT STILL REFUSES TO DO. It offers no action: there is no write path for
 * this board yet, and a button that only opens a drawer is a worse answer than
 * a link into the page that owns the work. There is no composer, because there
 * is no model on this page -- a follow-up is a count it can read now and the
 * page that owns it. There is no person switcher, for the reason above. And it
 * does not report an all-clear it did not measure: a block that fails, or
 * answers with columns its kind cannot draw, is COUNTED and said out loud.
 *
 * COLUMN CONTRACTS. The kind fixes the columns:
 *   decision  headline, tradeoff
 *   evidence  claim                        (detail, open_label, open_href extra)
 *   moved     label, value                 (note extra)
 *   quiet     label
 *   followup  label, open_href
 *   link      from_key, to_key, state      (mark extra)
 *   coverage  area, checks, wired, asks, state   (open_href, note extra)
 * A block whose first row is missing a required column is counted as broken,
 * not drawn with blanks -- a half-drawn block is how a board starts lying.
 *
 * Generic by construction: no company, entity_key or id appears anywhere here.
 */
(function () {
  'use strict';

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /* open_href arrives from a database row, so it is checked here rather than
   * trusted. A row that fails the check is drawn WITHOUT its button instead of
   * being dropped, because the claim itself is still true. */
  /* A page this board is allowed to send someone to. One of SILO's own v2
   * pages, in a folder or not -- some pages live one level down -- and nothing
   * else. A dot IS allowed in a segment, so `..` is refused separately rather
   * than left to the pattern. */
  var HREF_OK = /^\/v2\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.html(\?[A-Za-z0-9=&_.%-]*)?$/;
  function hrefOk(href) {
    return HREF_OK.test(href) && href.indexOf('..') < 0;
  }

  var REQUIRED = {
    decision: ['headline', 'tradeoff'],
    evidence: ['claim'],
    moved:    ['label', 'value'],
    quiet:    ['label'],
    followup: ['label', 'open_href'],
    link:     ['from_key', 'to_key', 'state'],
    coverage: ['area', 'checks', 'wired', 'asks', 'state'],
    match:    ['readiness_id', 'product', 'listing', 'units', 'reason']
  };

  /* The order the page draws, whatever order the rows arrive in. A kind this
   * page does not know (the four PR 1 suite kinds, or one added later by a
   * migration this file has not caught up with) is not drawn at all -- and
   * because it is never drawn it is never counted as read either. */
  var ORDER = ['decision', 'match', 'evidence', 'moved', 'quiet', 'followup', 'link'];

  /* Coverage is deliberately NOT in that list. It belongs to no job -- it is
   * the view that says what every loop put together does and does not watch --
   * so it is found by its kind and drawn on its own. */
  var COVERAGE = 'coverage';

  /* Likely listings: a launch product the snapshot does not know by the name
   * the launch gives it, and the listing it most likely sells under. Blake,
   * 2026-12-12, on Tech Travel: it "reads as false claims cause is ready
   * technically" -- the products were in stock under other names. The move is
   * ON this page: a person confirms the listing and the launch is read again. */
  var MATCH = 'match';
  var MATCH_CAP = 50;

  /* How long before it looks again by itself, and how often it checks whether
   * it is time. Nothing fires while the tab is hidden. */
  var RELOOK_MS = 5 * 60 * 1000;
  var TICK_MS = 30 * 1000;

  var SEEN_KEY = 'silo.today.seen.v2';
  // v1 held the answers themselves. Removed on sight, not just abandoned.
  var OLD_SEEN_KEYS = ['silo.today.seen.v1'];

  var S = {
    db: null,
    linking: false,
    linkNote: '',
    company: null,
    person: '',
    jobs: null,            // null until read; [] means none ship for this workspace
    job: null,             // the job_key being shown
    audience: null,        // which loop is being read; null until the jobs land
    view: 'loop',          // 'loop' or 'coverage'
    cov: null,             // the coverage block's entry, once it has answered
    blocks: null,          // every block row this workspace can read, any job
    entries: {},           // job_key -> [{ block, rows, pending, failed, broken, moved }]
    loading: {},           // job_key -> true
    error: {},             // job_key -> message
    readAt: {},            // job_key -> Date
    lastLook: {},          // block_key -> Date this browser last read that block
    moved: {},             // block_key -> true, this check is not what it was
    open: {},              // block_key -> true  (its dock is open)
    pick: null,            // block_key of the node open on the circuit
    why: false,            // the checks behind the decision are showing
    timer: null
  };

  /* ------------------------------------------------------------------ SQL */

  function companyLiteral() {
    var id = S.company && S.company.id;
    if (!id || !UUID.test(String(id))) throw new Error('No active company');
    return "'" + id + "'::uuid";
  }

  /** The block's declared SELECT with its one placeholder filled in. The
   *  placeholder is the only substitution: nothing else about the query is
   *  built here, which is what keeps the SQL reviewable in the migration. */
  function fill(query) {
    return String(query).split('{{company}}').join(companyLiteral());
  }

  /** What the dock SHOWS. The company id is the viewer's own workspace and
   *  adds nothing to a reader, so the dock shows the declared form with a
   *  readable name in its place -- the query as the migration wrote it. */
  function shown(query) {
    return String(query).split('{{company}}').join('$company').trim();
  }

  async function runBlock(block) {
    var r = await S.db.rpc('chat_run_readonly_query', { query: fill(block.query), p_offset: 0 });
    if (r.error) throw new Error(r.error.message || 'Query failed');
    if (!Array.isArray(r.data)) throw new Error('Unexpected response');
    // chat_run_readonly_query pages at 1000 rows, so a full page is a
    // TRUNCATED answer. Every block declares its own limit; one that comes
    // back full has lost its limit, and a truncated board is a wrong board.
    if (r.data.length >= 1000) throw new Error('Block returned a full page');
    return r.data;
  }

  /** True when the first row carries every column the kind promises. */
  function keeps(kind, rows) {
    // A match block with nothing to offer is the good case: nothing on the
    // launch is unlinked. Every other kind always answers with a row.
    if (!rows.length) return kind === MATCH;
    var need = REQUIRED[kind] || [];
    var first = rows[0] || {};
    for (var i = 0; i < need.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(first, need[i])) return false;
    }
    return true;
  }

  /* ------------------------------------------------- what moved since then */

  /* A DIGEST of the answer a check gave -- NEVER the answer itself.
   *
   * The comparison only needs equality, and what these blocks answer with
   * includes a bank balance and the last four of an account. localStorage
   * outlives a sign-out and belongs to the browser, not to the session, so an
   * answer left there is readable by the next person at a shared machine --
   * where RLS would refuse the live query outright. So the rows are hashed and
   * thrown away: two 32-bit mixes over the serialised rows, which is enough to
   * tell "the same answer" from "a different one" and carries none of it. */
  function rowSig(rows) {
    var text;
    try { text = JSON.stringify(rows); } catch (e) { text = String(rows && rows.length); }
    var a = 0x811c9dc5, b = 0x9e3779b9;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619) >>> 0;
      b = Math.imul((b + c) >>> 0, 2246822519) >>> 0;
      b = ((b << 13) | (b >>> 19)) >>> 0;
    }
    return ('0000000' + a.toString(16)).slice(-8) + ('0000000' + b.toString(16)).slice(-8);
  }

  function seenStore() {
    try {
      // Anything written by an older shape of this file held the answers, not
      // a digest of them. Clear it rather than leave it sitting there.
      for (var i = 0; i < OLD_SEEN_KEYS.length; i++) window.localStorage.removeItem(OLD_SEEN_KEYS[i]);
      var raw = window.localStorage.getItem(SEEN_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      // Private browsing, a full store, or somebody else's JSON under the key.
      // A page that cannot remember still has to draw.
      return {};
    }
  }

  function seenKey(blockKey) {
    return String((S.company && S.company.id) || 'none') + '|' + String(blockKey);
  }

  /** Compare this answer with the one this browser last saw, then record it.
   *  Sets S.moved for the session: a check that moved stays lit while you are
   *  reading, including through a later look that finds it unchanged. */
  function noteAnswer(entry) {
    var key = entry.block.block_key;
    var store = seenStore();
    var slot = store[seenKey(key)];
    var sig = rowSig(entry.rows);
    if (slot && typeof slot.sig === 'string') {
      if (slot.at) S.lastLook[key] = new Date(slot.at);
      if (slot.sig !== sig) S.moved[key] = true;
    }
    entry.moved = !!S.moved[key];
    store[seenKey(key)] = { sig: sig, at: new Date().toISOString() };
    try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(store)); } catch (e) { /* nothing to do */ }
  }

  function movedCount(entries) {
    var n = 0;
    (entries || []).forEach(function (e) { if (e.moved) n += 1; });
    return n;
  }

  /* ------------------------------------------------------------- loading */

  async function loadJobs() {
    var jobs = await S.db
      .from('silo_board_jobs')
      .select('job_key, question, slot, audience, audience_label')
      .order('slot');
    if (jobs.error) throw new Error(jobs.error.message || 'Could not read the board');
    /* Every block this workspace can read, job or no job: the coverage block
     * belongs to no job on purpose. The read policy already refuses a block
     * that is switched off, which is what retired the thirteen suite blocks,
     * so nothing here has to filter for that. */
    var blocks = await S.db
      .from('silo_board_blocks')
      .select('block_key, job_key, slot, kind, title, subtitle, area_key, query')
      .order('slot');
    if (blocks.error) throw new Error(blocks.error.message || 'Could not read the board');
    S.jobs = jobs.data || [];
    S.blocks = blocks.data || [];
    if (!S.audience && S.jobs.length) S.audience = audienceOf(S.jobs[0]);
    var mine = jobsOf(S.audience);
    if (!S.job && mine.length) S.job = mine[0].job_key;
  }

  /* ----------------------------------------------------------- audiences */

  function audienceOf(job) {
    return String((job && job.audience) || 'owner');
  }

  /** The audiences, in the order their first job sits in, each with the word
   *  the switcher shows. A job whose audience carries no label is shown under
   *  its own key rather than being hidden: an unlabelled loop is still a loop. */
  function audiences() {
    var seen = {};
    var out = [];
    (S.jobs || []).forEach(function (j) {
      var key = audienceOf(j);
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ key: key, label: String(j.audience_label || key) });
    });
    return out;
  }

  function jobsOf(audience) {
    return (S.jobs || []).filter(function (j) { return audienceOf(j) === audience; });
  }

  function coverageBlock() {
    var all = S.blocks || [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].kind === COVERAGE && !all[i].job_key) return all[i];
    }
    return null;
  }

  /** The coverage block, run once and kept. It reads the board's own rows and
   *  the questions the reader can see, so it moves far more slowly than a
   *  check does; a re-read is what the Look again button is for. */
  async function loadCoverage(force) {
    var block = coverageBlock();
    if (!block) return;
    if (S.cov && S.cov.pending) return;
    if (S.cov && !force) return;
    S.cov = { block: block, rows: [], pending: true, failed: false, broken: false, moved: false };
    render();
    try {
      var rows = await runBlock(block);
      S.cov.rows = rows;
      if (!keeps(COVERAGE, rows)) {
        S.cov.broken = true;
        if (window.console) window.console.warn('Coverage block broke its own column contract');
      }
    } catch (err) {
      S.cov.failed = true;
      if (window.console) window.console.warn('Coverage block failed', err.message || err);
    }
    S.cov.pending = false;
    render();
  }

  function blocksOf(jobKey) {
    return (S.blocks || [])
      .filter(function (b) { return b.job_key === jobKey && ORDER.indexOf(b.kind) >= 0; })
      .sort(function (a, b) {
        var ka = ORDER.indexOf(a.kind), kb = ORDER.indexOf(b.kind);
        if (ka !== kb) return ka - kb;
        return (a.slot || 0) - (b.slot || 0);
      });
  }

  async function loadJob(jobKey, force) {
    if (!jobKey || !S.blocks) return;
    if (S.loading[jobKey]) return;
    if (S.entries[jobKey] && !force) return;
    S.loading[jobKey] = true;
    S.error[jobKey] = '';

    var mine = blocksOf(jobKey);
    // Every block is on the page from the first frame as a check still
    // running, and each one replaces itself the moment it answers. A board
    // that appears all at once cannot show you what it is doing.
    var entries = mine.map(function (b) {
      return { block: b, rows: [], pending: true, failed: false, broken: false, moved: !!S.moved[b.block_key] };
    });
    S.entries[jobKey] = entries;
    render();

    function settle(entry, rows, err) {
      entry.pending = false;
      if (err) {
        entry.failed = true;
        if (window.console) window.console.warn('Board block failed: ' + entry.block.block_key, err.message || err);
      } else {
        entry.rows = rows;
        if (!keeps(entry.block.kind, rows)) {
          // The query ran and answered with something this kind cannot draw,
          // which is a column renamed under the block. Counted and logged like
          // a failure, or a malfunction becomes indistinguishable from "there
          // was nothing to say".
          entry.broken = true;
          if (window.console) {
            window.console.warn('Board block broke its own column contract: '
              + entry.block.block_key + ' (' + entry.block.kind + ')');
          }
        } else {
          noteAnswer(entry);
        }
      }
      S.readAt[jobKey] = new Date();
      render();
    }

    try {
      await Promise.all(entries.map(function (entry) {
        return runBlock(entry.block).then(
          function (rows) { settle(entry, rows, null); },
          function (err) { settle(entry, [], err); }
        );
      }));
    } catch (err) {
      S.error[jobKey] = err.message || String(err);
    } finally {
      S.loading[jobKey] = false;
      render();
    }
  }

  /* ----------------------------------------------------------- rendering */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function section(label, cls) {
    var sec = el('div', 'tb-sec' + (cls ? ' ' + cls : ''));
    sec.appendChild(el('div', 'tb-sec-label', label));
    sec.appendChild(el('div', 'tb-sec-rule'));
    return sec;
  }

  function cellText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }

  /* The dock: the block's own query, the rows it returned, and the line saying
   * what those rows are not. This is the whole difference between a page that
   * tells you something and a page you can check. */
  function drawDock(entry) {
    var dock = el('div', 'tb-dock');
    dock.setAttribute('data-dock', entry.block.block_key);

    dock.appendChild(el('pre', 'tb-dock-sql bcn-mono', shown(entry.block.query)));

    var rows = entry.rows || [];
    if (!rows.length) {
      dock.appendChild(el('div', 'tb-dock-empty', 'It returned nothing.'));
    } else {
      var cols = Object.keys(rows[0] || {});
      var table = el('table', 'bcn-table tb-dock-table');
      var thead = el('thead');
      var hr = el('tr');
      cols.forEach(function (c) { hr.appendChild(el('th', null, c)); });
      thead.appendChild(hr);
      table.appendChild(thead);
      var tbody = el('tbody');
      rows.forEach(function (row) {
        var tr = el('tr');
        cols.forEach(function (c) { tr.appendChild(el('td', 'bcn-mono', cellText(row[c]))); });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      dock.appendChild(table);
    }

    if (entry.block.subtitle) dock.appendChild(el('div', 'tb-dock-note', entry.block.subtitle));
    return dock;
  }

  /* The decision, the why, and ONE next move. Blake, 2026-12-12: "The main
   * view on both should show one decision, why, and one next move." So the
   * trade-off is the why and the decision's own link is the move -- one
   * button, drawn as the primary thing on the page, with everything that
   * stands behind it folded away under it. */
  function drawDecision(entry) {
    var row = entry.rows[0];
    var box = el('section', 'tb-decision');
    box.setAttribute('data-block', entry.block.block_key);
    box.appendChild(el('h2', 'tb-decision-head', row.headline));
    box.appendChild(el('div', 'tb-decision-trade', row.tradeoff));
    var acts = el('div', 'tb-decision-acts');
    var link = openLink(row);
    if (link) { link.className = 'bcn-btn bcn-btn--primary tb-move'; acts.appendChild(link); }
    acts.appendChild(sourceChip(entry));
    box.appendChild(acts);
    if (S.open[entry.block.block_key]) box.appendChild(drawDock(entry));
    return box;
  }

  /* The page that OWNS the work. v4 is a second door, never a replacement, so
   * a claim says which page holds the record behind it and goes there. The
   * href is matched, not trusted: it arrives from a table row. */
  function openLink(row) {
    var href = row && row.open_href ? String(row.open_href) : '';
    if (!href || !hrefOk(href)) return null;
    var link = el('a', 'bcn-btn tb-open', row.open_label || 'Open');
    link.href = href;
    return link;
  }

  function sourceChip(entry) {
    var key = entry.block.block_key;
    var open = !!S.open[key];
    var chip = el('button', 'tb-chip' + (open ? ' tb-chip--open' : ''), open ? 'Hide the query' : 'Open the query');
    chip.type = 'button';
    chip.setAttribute('data-chip', key);
    chip.setAttribute('aria-expanded', open ? 'true' : 'false');
    chip.addEventListener('click', function () {
      if (S.open[key]) delete S.open[key]; else S.open[key] = true;
      render();
    });
    return chip;
  }

  /* Whether the decision already carries the page's one primary move. While
   * the move is "confirm the listings below", the decision ships without a
   * link and the match block's Confirm-all is the primary press. */
  function decisionHasMove(entries) {
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.block.kind === 'decision' && !e.pending && !e.failed && !e.broken && e.rows[0]) {
        var href = e.rows[0].open_href ? String(e.rows[0].open_href) : '';
        return !!href && hrefOk(href);
      }
    }
    return false;
  }

  function unitCount(v) {
    var n = parseInt(String(v == null ? '' : v).replace(/,/g, ''), 10);
    return isFinite(n) && n > 0 ? n : 0;
  }

  /* A tie is never confirmed for anyone: two listings scoring the same is a
   * question for a person, so a tied row has no press of its own and is left
   * out of Confirm all. */
  function confirmable(row) {
    return !(Number(row.others) > 0) && !!row.readiness_id && !!row.listing;
  }

  function drawMatch(entry, jobKey, primary) {
    var rows = entry.rows;
    var sec = el('section', 'tb-match');
    sec.setAttribute('data-block', entry.block.block_key);

    var units = 0;
    var ready = [];
    rows.forEach(function (r) {
      units += unitCount(r.units);
      if (confirmable(r)) ready.push(r);
    });
    var head = el('div', 'tb-match-head');
    head.appendChild(el('span', 'tb-match-title', entry.block.title || 'Likely listings'));
    head.appendChild(el('span', 'tb-match-sum bcn-mono',
      rows.length + (rows.length === 1 ? ' product · ' : ' products · ')
      + units.toLocaleString('en-US') + (units === 1 ? ' unit' : ' units') + ' under these names'));
    sec.appendChild(head);

    var table = el('table', 'bcn-table tb-matchtable');
    table.setAttribute('data-mobile', 'rows');
    var hr = el('tr');
    [['On the launch', null], ['Sells as', null], ['Units', 'num'], ['Why', null], ['', 'tb-match-go']]
      .forEach(function (c) { hr.appendChild(el('th', c[1], c[0])); });
    var thead = el('thead');
    thead.appendChild(hr);
    table.appendChild(thead);
    var body = el('tbody');
    rows.forEach(function (r) {
      var tr = el('tr', Number(r.others) > 0 ? 'tb-matchrow--tie' : null);
      tr.setAttribute('data-readiness', String(r.readiness_id));
      tr.appendChild(el('td', 'tb-match-product', r.product));
      tr.appendChild(el('td', 'tb-match-listing', r.listing));
      tr.appendChild(el('td', 'num bcn-mono', r.units));
      tr.appendChild(el('td', 'tb-match-why', r.reason));
      var go = el('td', 'tb-match-go');
      if (confirmable(r)) {
        var b = el('button', 'bcn-btn tb-match-one', 'Confirm');
        b.type = 'button';
        b.setAttribute('data-confirm', String(r.readiness_id));
        b.disabled = !!S.linking;
        b.addEventListener('click', function () { confirmListings([r], jobKey); });
        go.appendChild(b);
      } else {
        go.appendChild(el('span', 'tb-match-tie', 'Pick in Launch Calendar'));
      }
      tr.appendChild(go);
      body.appendChild(tr);
    });
    table.appendChild(body);
    sec.appendChild(table);

    var acts = el('div', 'tb-decision-acts');
    if (ready.length) {
      var all = el('button', 'bcn-btn' + (primary ? ' bcn-btn--primary tb-move' : '') + ' tb-match-all',
        ready.length === 1 ? 'Confirm this listing'
          : ready.length > MATCH_CAP ? 'Confirm the first ' + MATCH_CAP
          : 'Confirm all ' + ready.length);
      all.type = 'button';
      all.id = 'tb-match-all';
      all.disabled = !!S.linking;
      all.addEventListener('click', function () { confirmListings(ready.slice(0, MATCH_CAP), jobKey); });
      acts.appendChild(all);
    }
    acts.appendChild(sourceChip(entry));
    sec.appendChild(acts);
    if (S.linkNote) sec.appendChild(el('div', 'tb-match-note', S.linkNote));
    if (S.open[entry.block.block_key]) sec.appendChild(drawDock(entry));
    return sec;
  }

  /* One call for the lot, all or nothing on the database side. The function
   * is SECURITY INVOKER, so what a person may link is what the launch tables
   * already let them change; a refused row fails the whole batch. */
  async function confirmListings(list, jobKey) {
    if (S.linking || !list.length || !S.db) return;
    S.linking = true;
    S.linkNote = '';
    render();
    var pairs = list.map(function (r) {
      return { readiness_id: String(r.readiness_id), listing_title: String(r.listing) };
    });
    var n = 0;
    try {
      var res = await S.db.rpc('silo_confirm_launch_listings', { p_pairs: pairs });
      if (!res || res.error) throw (res && res.error) || new Error('no answer');
      n = Number(res.data) || 0;
    } catch (err) {
      S.linkNote = 'Nothing was linked: ' + ((err && err.message) || String(err));
      S.linking = false;
      render();
      return;
    }
    // Once every listing is linked the match block answers nothing and is not
    // drawn, so the outcome goes on the page's own status line, not in it.
    S.linkNote = '';
    pageStatus('Linked ' + n + (n === 1 ? ' product' : ' products') + '. The launch is read again under '
      + (n === 1 ? 'its listing name.' : 'their listing names.'), 'pos');
    S.linking = false;
    loadJob(jobKey, true);
  }

  function pageStatus(msg, type) {
    var box = typeof document !== 'undefined' ? document.getElementById('status') : null;
    if (!box) return;
    box.className = 'bcn-status bcn-status--' + type;
    box.textContent = msg;
    box.hidden = false;
  }

  function drawEvidence(entry, n) {
    var row = entry.rows[0];
    var sec = el('section', 'tb-ev');
    sec.setAttribute('data-block', entry.block.block_key);

    var grid = el('div', 'tb-ev-row');
    grid.appendChild(el('div', 'tb-ev-num bcn-mono', (n < 10 ? '0' : '') + n));

    var main = el('div', 'tb-ev-main');
    if (entry.block.title) main.appendChild(el('div', 'tb-ev-label', entry.block.title));
    main.appendChild(el('div', 'tb-ev-claim', row.claim));
    if (row.detail) main.appendChild(el('div', 'tb-ev-detail', row.detail));
    grid.appendChild(main);

    var acts = el('div', 'tb-ev-acts');
    if (entry.moved) acts.appendChild(el('span', 'tb-moved-tag', 'moved'));
    acts.appendChild(sourceChip(entry));
    var link = openLink(row);
    if (link) acts.appendChild(link);
    grid.appendChild(acts);

    sec.appendChild(grid);
    if (S.open[entry.block.block_key]) sec.appendChild(drawDock(entry));
    return sec;
  }

  function drawMoved(entry) {
    var sec = el('section', 'tb-moved');
    sec.setAttribute('data-block', entry.block.block_key);
    var band = el('div', 'tb-moved-band');
    entry.rows.forEach(function (row) {
      var cell = el('div', 'tb-moved-cell');
      cell.appendChild(el('div', 'tb-moved-label', row.label));
      cell.appendChild(el('div', 'tb-moved-value bcn-mono', row.value));
      if (row.note) cell.appendChild(el('div', 'tb-moved-note', row.note));
      band.appendChild(cell);
    });
    sec.appendChild(band);
    var acts = el('div', 'tb-decision-acts tb-moved-acts');
    acts.appendChild(sourceChip(entry));
    sec.appendChild(acts);
    if (S.open[entry.block.block_key]) sec.appendChild(drawDock(entry));
    return sec;
  }

  /* Follow-ups: a count this workspace can read right now, and the page that
   * owns the work behind it. A row whose href this page will not follow is not
   * drawn at all -- unlike a claim, a chip with nowhere to go says nothing. */
  function drawFollow(entry) {
    var strip = el('div', 'tb-follow');
    strip.setAttribute('data-block', entry.block.block_key);
    var drawn = 0;
    entry.rows.forEach(function (row) {
      var href = row && row.open_href ? String(row.open_href) : '';
      if (!href || !hrefOk(href)) return;
      var chip = el('a', 'tb-follow-chip', row.label);
      chip.href = href;
      strip.appendChild(chip);
      drawn += 1;
    });
    return drawn ? strip : null;
  }

  /* The trace strip: the read clock, then one pill per check, so the page says
   * what it looked at before you read a word of what it concluded. A pill is
   * amber where that check is not what it was when this browser last read it,
   * and pulsing while it is still running. */
  function drawTrace(entries) {
    var strip = el('div', 'tb-trace');
    strip.appendChild(clockPill(entries));
    entries.forEach(function (entry) {
      var state = entry.pending ? 'live'
        : (entry.failed || entry.broken) ? 'bad'
        : entry.moved ? 'moved' : 'ok';
      var label = entry.block.title
        || (entry.block.kind === 'decision' ? 'the decision'
            : entry.block.kind === 'quiet' ? 'everything else'
            : entry.block.kind === 'followup' ? 'where to go next'
            : entry.block.kind === 'link' ? 'the hand-offs' : entry.block.kind);
      var pill = el('span', 'tb-pill tb-pill--' + state);
      pill.setAttribute('data-pill', entry.block.block_key);
      pill.appendChild(el('b', 'tb-pill-dot'));
      pill.appendChild(el('span', null, label));
      strip.appendChild(pill);
    });
    var moved = movedCount(entries);
    var sum = el('span', 'tb-pill tb-pill--sum' + (moved ? ' tb-pill--moved' : ''));
    sum.appendChild(el('b', 'tb-pill-dot'));
    sum.appendChild(el('span', null, moved + ' of ' + entries.length + ' moved'));
    strip.appendChild(sum);
    return strip;
  }

  /** "looked 3 min ago", and it keeps counting. */
  function clockText(jobKey) {
    if (S.loading[jobKey]) return 'looking now';
    var at = S.readAt[jobKey];
    if (!at) return 'not looked yet';
    var mins = Math.floor((Date.now() - at.getTime()) / 60000);
    if (mins < 1) return 'looked just now';
    if (mins === 1) return 'looked 1 min ago';
    if (mins < 60) return 'looked ' + mins + ' min ago';
    var hrs = Math.floor(mins / 60);
    return hrs === 1 ? 'looked 1 hour ago' : 'looked ' + hrs + ' hours ago';
  }

  function clockPill(entries) {
    var jobKey = S.job;
    var pill = el('span', 'tb-pill tb-pill--clock');
    pill.setAttribute('data-clock', '1');
    pill.appendChild(el('b', 'tb-pill-dot'));
    pill.appendChild(el('span', 'tb-clock-text', clockText(jobKey)));
    var ran = (entries || []).filter(function (e) { return !e.pending && !e.failed && !e.broken; }).length;
    pill.appendChild(el('span', null, '· ' + ran + ' of ' + (entries || []).length + ' checks'));
    return pill;
  }

  function currentJob() {
    var jobs = S.jobs || [];
    for (var i = 0; i < jobs.length; i++) if (jobs[i].job_key === S.job) return jobs[i];
    var mine = jobsOf(S.audience);
    return mine[0] || jobs[0] || null;
  }


  /* ------------------------------------------------------------ circuit */

  /* The evidence blocks, as nodes, in the order their slots put them around
   * the ring. A check still running is a node too: a ring that appears only
   * once everything has answered cannot show you what it is doing. */
  function circuitNodes(entries, links) {
    // Only a check a HAND-OFF NAMES is a node. Blake, 2026-12-12: "Keep
    // workspace-wide AP and cash warnings out of the launch verdict unless
    // they actually affect it." Those checks are still on the page; they are
    // simply not part of this loop, and a ring that drew every check would be
    // claiming they were.
    var named = {};
    (links || []).forEach(function (r) { named[String(r.from_key)] = 1; named[String(r.to_key)] = 1; });
    return entries
      .filter(function (e) { return e.block.kind === 'evidence' && !e.failed && !e.broken; })
      .filter(function (e) { return named[e.block.block_key] === 1; })
      .map(function (e) {
        return {
          key: e.block.block_key,
          /* What TRAVELS between two loops is the area of the business, not
           * the check: money owed is on the launch loop and on the money loop,
           * measured by a different query in each, and keeping its node is
           * what makes the switch read as one surface recomposing. A check
           * with no area travels as itself and simply stays put. */
          travel: e.block.area_key || e.block.block_key,
          label: e.block.title || 'check',
          pending: !!e.pending,
          moved: !!e.moved
        };
      });
  }

  function linkEntryOf(entries) {
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.block.kind === 'link' && !e.pending && !e.failed && !e.broken) return e;
    }
    return null;
  }

  function entryByKey(entries, key) {
    for (var i = 0; i < entries.length; i++) if (entries[i].block.block_key === key) return entries[i];
    return null;
  }

  /** Which node the ring opens on: the first one a measured break touches, so
   *  the page opens on the thing that is wrong rather than on whatever sorts
   *  first. With nothing broken it opens on nothing. */
  function firstBroken(nodes, rows) {
    /* Read the wires the ring will actually DRAW, not the raw rows: a break
     * whose other end names a check that failed or was renamed is dropped by
     * the drawing, and selecting its node would open the page on a node with
     * a green light and no visible fault. */
    var ic = window.SiloTodayCircuit && window.SiloTodayCircuit._internals;
    var ws = ic && ic.wires ? ic.wires(nodes, rows) : [];
    for (var i = 0; i < ws.length; i++) {
      if (ws[i].state === 'break') return nodes[ws[i].a].key;
    }
    return null;
  }

  /* The claim behind whichever node is open, under the ring, with its query.
   * The ring says WHERE; this says what the check actually read. */
  function drawCaption(entry) {
    var wrap = el('div', 'tc-caption');
    wrap.setAttribute('data-caption', entry.block.block_key);
    var row = entry.rows[0] || {};
    wrap.appendChild(el('div', 'tc-caption-claim', row.claim));
    if (row.detail) wrap.appendChild(el('div', 'tc-caption-detail', row.detail));
    var acts = el('div', 'tb-decision-acts');
    if (entry.moved) acts.appendChild(el('span', 'tb-moved-tag', 'moved'));
    acts.appendChild(sourceChip(entry));
    var link = openLink(row);
    if (link) acts.appendChild(link);
    wrap.appendChild(acts);
    if (S.open[entry.block.block_key]) wrap.appendChild(drawDock(entry));
    return wrap;
  }

  /** The ring, or null when this page cannot honestly draw one: no link block
   *  answered, too few nodes, or the drawing module did not load. */
  /* Which checks the ring answered for, so the numbered list can keep the
   * ones it did NOT. Null when no ring was drawn. */
  var ringKeys = null;

  function drawCircuit(entries) {
    ringKeys = null;
    if (!window.SiloTodayCircuit || !window.SiloTodayCircuit.draw) return null;
    var linkEntry = linkEntryOf(entries);
    if (!linkEntry) return null;
    var nodes = circuitNodes(entries, linkEntry.rows);
    if (!nodes.length) return null;

    if (S.pick && !entryByKey(entries, S.pick)) S.pick = null;
    if (!S.pick) S.pick = firstBroken(nodes, linkEntry.rows);

    var svg = window.SiloTodayCircuit.draw({
      nodes: nodes,
      links: linkEntry.rows,
      selected: S.pick,
      onPick: function (key) {
        /* The ring OPENS on the break, so the break node is the most likely
         * first press. Treating a press on the selected node as a deselect
         * made that press do nothing at all -- the next draw re-selected the
         * same node. A press on the selected node toggles its query instead. */
        if (S.pick === key) {
          if (S.open[key]) delete S.open[key]; else S.open[key] = true;
        } else {
          S.pick = key;
          S.open[key] = true;
        }
        render();
      }
    });
    if (!svg) return null;

    ringKeys = {};
    nodes.forEach(function (nd) { ringKeys[nd.key] = 1; });

    var wrap = el('div', 'tc-wrap');
    wrap.appendChild(svg);
    var picked = S.pick ? entryByKey(entries, S.pick) : null;
    if (picked && !picked.pending && !picked.failed && !picked.broken) wrap.appendChild(drawCaption(picked));
    return wrap;
  }

  /* The one control on the main view: everything the decision was read off,
   * folded away. The label is a count, not a sentence -- it says how much is
   * behind the decision before you decide whether to look. */
  function whyToggle(entries, evidenceCount) {
    /* Counted over the SAME checks the label counts. Counting every entry put
     * "6 checks · 7 moved" on the button, which reads as 7 of 6. */
    var moved = movedCount((entries || []).filter(function (e) { return e.block.kind === 'evidence'; }));
    var btn = el('button', 'tb-whybtn' + (S.why ? ' tb-whybtn--open' : ''));
    btn.type = 'button';
    btn.id = 'tb-why';
    btn.setAttribute('aria-expanded', S.why ? 'true' : 'false');
    btn.appendChild(el('span', 'tb-whybtn-k', S.why ? 'Hide the checks' : 'Show the checks'));
    btn.appendChild(el('span', 'tb-whybtn-n bcn-mono',
      evidenceCount + (evidenceCount === 1 ? ' check' : ' checks')
      + (moved ? ' · ' + moved + ' moved' : '')));
    btn.addEventListener('click', function () { S.why = !S.why; render(); });
    return btn;
  }

  /* The switcher: one pill per audience, and the lens that leaves the loops
   * behind and says what is watched. An audience is a VIEW -- the pills change
   * which loop you are reading, and change nothing about what you may read. */
  function drawLens() {
    var bar = el('div', 'tb-lens');
    var list = audiences();
    if (list.length > 1) {
      var seg = el('div', 'tb-seg');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Which loop to read');
      list.forEach(function (a) {
        var on = S.view === 'loop' && a.key === S.audience;
        var b = el('button', 'tb-segbtn' + (on ? ' tb-segbtn--on' : ''), a.label);
        b.type = 'button';
        b.setAttribute('data-audience', a.key);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.addEventListener('click', function () { pickAudience(a.key); });
        seg.appendChild(b);
      });
      bar.appendChild(seg);
    }
    if (coverageBlock()) {
      var on2 = S.view === 'coverage';
      var lens = el('button', 'tb-lensbtn' + (on2 ? ' tb-lensbtn--on' : ''),
        on2 ? 'Back to the loop' : 'What is watched');
      lens.type = 'button';
      lens.id = 'tb-lens';
      lens.setAttribute('aria-pressed', on2 ? 'true' : 'false');
      lens.addEventListener('click', function () {
        S.view = S.view === 'coverage' ? 'loop' : 'coverage';
        render();
        if (S.view === 'coverage') loadCoverage(false);
      });
      bar.appendChild(lens);
    }
    return bar.childNodes.length ? bar : null;
  }

  function pickAudience(key) {
    var mine = jobsOf(key);
    if (!mine.length) return;
    var wasLoop = S.view === 'loop';
    S.view = 'loop';
    if (wasLoop && key === S.audience) return;
    S.audience = key;
    S.job = mine[0].job_key;
    S.open = {};
    S.pick = null;
    render();
    loadJob(S.job, false);
  }

  /* What is watched, and what nothing is watching. The state column is the
   * point of the table: an area with no check is not a quiet area, it is an
   * unread one, and it says so in its own words rather than by being absent. */
  function drawCoverage(entry) {
    var wrap = el('div', 'tb-cov');
    if (!entry || !entry.block) {
      // The migration has not been applied, or no coverage block ships.
      wrap.appendChild(el('div', 'tb-empty', 'Nothing on this board measures its own coverage yet.'));
      return wrap;
    }
    wrap.setAttribute('data-block', entry.block.block_key);
    if (entry.pending) {
      wrap.appendChild(el('div', 'tb-empty', 'Reading what is watched.'));
      return wrap;
    }
    if (entry.failed || entry.broken) {
      wrap.appendChild(el('div', 'tb-empty',
        'What is watched could not be read, so nothing here says the board is covering your work.'));
      return wrap;
    }
    var rows = entry.rows || [];
    if (!rows.length) {
      wrap.appendChild(el('div', 'tb-empty', 'No area of the business is on this board yet.'));
      return wrap;
    }

    var blind = 0;
    var loose = 0;
    rows.forEach(function (r) {
      if (String(r.state) === 'nothing is watching it') blind += 1;
      if (String(r.state) === 'in none of the figures above') loose += 1;
    });

    var band = el('div', 'tb-covband');
    band.appendChild(covCell(String(rows.length - loose), 'areas on this board'));
    band.appendChild(covCell(String(blind), blind === 1 ? 'has nothing watching it' : 'have nothing watching it'));
    wrap.appendChild(band);

    var table = el('table', 'bcn-table tb-covtable');
    table.setAttribute('data-mobile', 'rows');
    var head = el('thead');
    var hr = el('tr');
    [['Area of the business', null], ['Checks', 'num'], ['On a loop', 'num'],
      ['Asked in 120 days', 'num tb-cov-askh'], ['State', null], ['Owns the work', 'tb-cov-go']]
      .forEach(function (c) { hr.appendChild(el('th', c[1], c[0])); });
    head.appendChild(hr);
    table.appendChild(head);
    var body = el('tbody');
    var most = 0;
    rows.forEach(function (r) { most = Math.max(most, askCount(r.asks)); });
    rows.forEach(function (r) {
      var tr = el('tr', 'tb-covrow--' + stateClass(r.state));
      tr.setAttribute('data-area', String(r.area));
      tr.appendChild(el('td', 'tb-cov-area', r.area));
      tr.appendChild(el('td', 'num bcn-mono', r.checks));
      tr.appendChild(el('td', 'num bcn-mono', r.wired));
      var ask = el('td', 'num bcn-mono tb-cov-ask');
      var bar = el('span', 'tb-covbar');
      var fill = el('span', 'tb-covbar-fill');
      fill.style.width = (most > 0 ? Math.round(askCount(r.asks) * 100 / most) : 0) + '%';
      bar.appendChild(fill);
      ask.appendChild(bar);
      ask.appendChild(el('span', 'tb-cov-askn', r.asks));
      tr.appendChild(ask);
      var st = el('td');
      st.appendChild(el('span', 'tb-covstate tb-covstate--' + stateClass(r.state), r.state));
      if (r.note) st.appendChild(el('div', 'tb-cov-note', r.note));
      tr.appendChild(st);
      var go = el('td', 'tb-cov-go');
      var link = openLink(r);
      if (link) { link.textContent = r.open_label || 'Open'; go.appendChild(link); }
      tr.appendChild(go);
      body.appendChild(tr);
    });
    table.appendChild(body);
    wrap.appendChild(table);

    var acts = el('div', 'tb-decision-acts');
    acts.appendChild(sourceChip(entry));
    wrap.appendChild(acts);
    if (S.open[entry.block.block_key]) wrap.appendChild(drawDock(entry));
    return wrap;
  }

  // "1,442" -> 1442; anything unreadable draws an empty bar, never a full one.
  function askCount(v) {
    var n = parseInt(String(v == null ? '' : v).replace(/,/g, ''), 10);
    return isFinite(n) && n > 0 ? n : 0;
  }

  function covCell(value, label) {
    var cell = el('div', 'tb-moved-cell');
    cell.appendChild(el('div', 'tb-moved-value bcn-mono', value));
    cell.appendChild(el('div', 'tb-moved-label', label));
    return cell;
  }

  function stateClass(state) {
    var v = String(state || '');
    if (v === 'watched') return 'ok';
    if (v === 'nothing is watching it') return 'bad';
    return 'thin';
  }

  function render() {
    var root = document.getElementById('tb-root');
    if (!root) return;
    root.textContent = '';

    var job = currentJob();

    var lens = drawLens();
    if (lens) root.appendChild(lens);

    if (S.view === 'coverage') {
      root.className = 'tb-wrap tb-wrap--cov';
      var covBlock = coverageBlock();
      var covKick = el('div', 'tb-kick');
      covKick.appendChild(el('span', 'tb-kick-q', 'What is watched'));
      var covAgain = el('button', 'tb-again', 'Look again');
      covAgain.type = 'button';
      covAgain.id = 'tb-again';
      if (!covBlock) covAgain.disabled = true;
      covAgain.addEventListener('click', function () { loadCoverage(true); });
      covKick.appendChild(covAgain);
      root.appendChild(covKick);
      root.appendChild(drawCoverage(S.cov
        || { block: covBlock, rows: [], pending: true, failed: false, broken: false }));
      root.appendChild(el('div', 'tb-foot',
        'Every query here ran as you' + (S.person ? ', ' + S.person : '')
        + '. What you can read is what you could query yourself.'));
      return;
    }

    // More than one job in this audience: the questions are a switcher, never
    // a department menu. One job an audience ships today, so nothing is drawn.
    var mineJobs = jobsOf(S.audience);
    if (mineJobs.length > 1) {
      var tabs = el('div', 'bcn-tabs tb-tabs');
      mineJobs.forEach(function (j) {
        var b = el('button', 'bcn-tab' + (j.job_key === (job && job.job_key) ? ' bcn-tab--active' : ''), j.question);
        b.type = 'button';
        b.setAttribute('data-job', j.job_key);
        b.addEventListener('click', function () {
          if (S.job === j.job_key) return;
          S.job = j.job_key;
          S.open = {};
          render();
          loadJob(j.job_key, false);
        });
        tabs.appendChild(b);
      });
      root.appendChild(tabs);
    }

    var jobKey = job && job.job_key;

    var kick = el('div', 'tb-kick');
    kick.appendChild(el('span', 'tb-kick-q', job ? job.question : 'Today'));
    var again = el('button', 'tb-again', 'Look again');
    again.type = 'button';
    again.id = 'tb-again';
    if (!S.blocks || !jobKey) again.disabled = true;
    again.addEventListener('click', function () { loadJob(jobKey, true); });
    kick.appendChild(again);
    root.appendChild(kick);

    if (S.error[jobKey]) {
      root.appendChild(el('div', 'tb-empty', S.error[jobKey]));
      return;
    }

    if (S.jobs && !S.jobs.length) {
      root.appendChild(el('div', 'tb-empty', 'There is no job on this board yet.'));
      root.appendChild(el('div', 'tb-foot', 'Nothing was looked at, so nothing here says your work is clear.'));
      return;
    }

    var entries = S.entries[jobKey];
    if (!entries) return;

    if (!blocksOf(jobKey).length) {
      // No blocks at all: the migration has not been applied, or none ship.
      // Either way nothing was measured, which is not the same as nothing
      // needing attention.
      root.appendChild(el('div', 'tb-empty', 'There is nothing behind this question yet.'));
      root.appendChild(el('div', 'tb-foot', 'Nothing was looked at, so nothing here says your work is clear.'));
      return;
    }

    root.appendChild(drawTrace(entries));

    // Everything that stands BEHIND the decision goes in here, folded away
    // until it is asked for. Blake, 2026-12-12: "The main view on both should
    // show one decision, why, and one next move." The checks are still the
    // whole argument -- they are just not the first thing you read.
    var det = el('div', 'tb-detail');
    var drawn = 0;
    // The ring, when a link block answered. The numbered evidence below is
    // the same blocks in the shape a phone can read, and the shape this page
    // falls back to when no link block ships -- it is never removed, only
    // folded away by today-circuit.css on a screen wide enough for the ring.
    var ring = drawCircuit(entries);
    var ringPlaced = false;
    root.className = ring ? 'tb-wrap tb-wrap--ring' : 'tb-wrap';
    var broke = 0;
    var decisionDrawn = false;
    var evidence = 0;
    var follow = [];
    var openedWhy = false;
    var whySec = null;
    var offRing = 0;
    entries.forEach(function (entry) {
      if (entry.pending) return;
      if (entry.failed || entry.broken) { broke += 1; return; }
      var node = null;
      var into = det;
      if (entry.block.kind === 'decision') { node = drawDecision(entry); into = root; decisionDrawn = true; }
      else if (entry.block.kind === 'match') {
        // Under the decision, outside the fold: it IS the next move.
        node = entry.rows.length ? drawMatch(entry, jobKey, !decisionHasMove(entries)) : null;
        into = root;
      }
      else if (entry.block.kind === 'evidence') {
        if (!openedWhy) { whySec = section('Why', 'tb-sec--why'); det.appendChild(whySec); openedWhy = true; }
        evidence += 1;
        node = drawEvidence(entry, evidence);
        // A check the ring answered for is folded away beside it; a check NO
        // hand-off names has no node, so its claim, its detail and its query
        // have to stay reachable or they are on the page in name only.
        if (ring && ringKeys && ringKeys[entry.block.block_key]) node.className += ' tb-ev--onring';
        else offRing += 1;
      } else if (entry.block.kind === 'moved') {
        det.appendChild(section(entry.block.title || 'What moved'));
        node = drawMoved(entry);
      } else if (entry.block.kind === 'quiet') {
        node = el('div', 'tb-quiet', entry.rows[0].label);
      } else if (entry.block.kind === 'followup') {
        var strip = drawFollow(entry);
        if (strip) { follow.push(strip); drawn += 1; }
        node = null;
      }
      if (node) { into.appendChild(node); drawn += 1; }
      // The decision leads; the loop it was read off is the first thing inside
      // the fold, above the checks it is drawn from.
      if (ring && !ringPlaced && entry.block.kind === 'decision') {
        det.appendChild(ring); ringPlaced = true; drawn += 1;
      }
    });

    if (ring && !ringPlaced) { det.appendChild(ring); ringPlaced = true; drawn += 1; }

    if (follow.length) {
      det.appendChild(section('Where to go next'));
      follow.forEach(function (n) { det.appendChild(n); });
    }

    // With every check on the ring there is nothing under this heading once
    // the ring is up, and a heading over nothing reads as a block that failed.
    if (ring && whySec && !offRing) whySec.className += ' tb-sec--empty';

    // The decision is the whole main view. If the decision itself could not be
    // read, leaving the fold shut would leave the reader with a question, a
    // button and nothing else; the checks are then the answer. Only once the
    // job has finished answering: the page draws each block AS it answers, and
    // every job is decisionless for the first paint.
    if (!decisionDrawn && !S.loading[jobKey] && det.childNodes.length) S.why = true;

    if (det.childNodes.length) {
      root.appendChild(whyToggle(entries, evidence));
      det.hidden = !S.why;
      root.appendChild(det);
    }

    if (!drawn && !S.loading[jobKey]) {
      root.appendChild(el('div', 'tb-empty', broke
        ? 'This board could not be read. ' + (broke === 1 ? 'Its one block' : 'All ' + broke + ' of its blocks')
          + ' failed, so nothing here says anything about your work.'
        : 'Nothing answered this question.'));
    } else if (broke) {
      // Something IS drawn, so the board is not empty -- but it is not whole,
      // and a reader deciding from it should know which.
      root.appendChild(el('div', 'tb-empty', broke === 1
        ? 'One check could not be read, so something is missing from this answer.'
        : broke + ' checks could not be read, so something is missing from this answer.'));
    }

    root.appendChild(el('div', 'tb-foot',
      'Every query here ran as you' + (S.person ? ', ' + S.person : '')
      + '. What you can read is what you could query yourself.'));
  }

  /* The clock counts without redrawing the page, and the board looks again by
   * itself -- never while the tab is in the background, because a board nobody
   * is reading does not need to be current. */
  function tick() {
    if (typeof document !== 'undefined' && document.hidden) return;
    var node = document.querySelector('.tb-clock-text');
    if (node) node.textContent = clockText(S.job);
    var at = S.readAt[S.job];
    if (at && !S.loading[S.job] && Date.now() - at.getTime() >= RELOOK_MS) loadJob(S.job, true);
  }

  function startClock() {
    if (S.timer || typeof window === 'undefined' || !window.setInterval) return;
    S.timer = window.setInterval(tick, TICK_MS);
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
  }

  /* ----------------------------------------------------------------- boot */

  async function boot(opts) {
    S.db = opts.db;
    S.company = opts.company;
    S.person = opts.person || '';
    render();
    try {
      await loadJobs();
    } catch (err) {
      S.error[S.job] = err.message || String(err);
      render();
      return;
    }
    render();
    startClock();
    await loadJob(S.job, false);
  }

  window.SiloTodayBoard = {
    boot: boot,
    // Named for the tests, which assert the contracts rather than the pixels.
    _internals: {
      REQUIRED: REQUIRED, ORDER: ORDER, HREF_OK: HREF_OK, keeps: keeps, fill: fill, shown: shown,
      blocksOf: blocksOf, rowSig: rowSig, noteAnswer: noteAnswer, clockText: clockText,
      circuitNodes: circuitNodes, linkEntryOf: linkEntryOf, firstBroken: firstBroken,
      drawCircuit: drawCircuit, COVERAGE: COVERAGE, hrefOk: hrefOk,
      audiences: audiences, audienceOf: audienceOf, jobsOf: jobsOf,
      coverageBlock: coverageBlock, loadCoverage: loadCoverage, stateClass: stateClass, askCount: askCount,
      MATCH: MATCH, confirmable: confirmable, confirmListings: confirmListings, decisionHasMove: decisionHasMove,
      SEEN_KEY: SEEN_KEY, RELOOK_MS: RELOOK_MS, tick: tick, state: S
    }
  };
})();
