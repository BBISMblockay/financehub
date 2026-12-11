/* Today -- the board SILO has already looked at, by suite.
 *
 * WHAT IT IS. Blake, 2026-12-11: "v4 can be ask silo in concept but like a
 * proactive generative ask silo page and not stale waiting for prompts", and
 * then, on the first mockup, "How would this look to workers this feels like
 * ceo board lol" and "If all same just call it more suite or department and
 * say hello Jenny." So this page opens already full, and it is honest about
 * whose board it is: it greets the person by name and says plainly that
 * everyone in the suite sees these same rows.
 *
 * WHERE EVERY WORD COMES FROM. public.silo_board_blocks (migration
 * 20261211090000) -- one row per block, carrying its kind, its title and one
 * declared SELECT, written only by migration. This file runs those queries
 * through `chat_run_readonly_query` (SECURITY INVOKER, SELECT-only), so RLS is
 * the tenant boundary exactly as on every other page, and a board costs no
 * model call at all. Nothing here is generated, and nothing here writes.
 *
 * WHAT IT REFUSES TO DO. It does not restate a number another page owns in
 * different words: a queue row names its own record and opens the page that
 * owns it, and that page stays the record. It does not offer an action,
 * because PR 1 ships no write path and a button that only opens a drawer is a
 * worse answer than a link. It does not call a row "yours" unless the record
 * actually names the person -- on production `assigned_to` is null on every
 * open payment request, so almost every finance row reads "anyone in accounts
 * payable", which is the truth about the data and not a personalisation.
 *
 * COLUMN CONTRACTS. A block declares its kind and the kind fixes the columns:
 *   lead     headline, detail
 *   queue    title, detail, record, open_label, open_href  (tone, is_mine extra)
 *   numbers  label, value                                  (tone extra)
 *   bars     label, value, pct                             (tone extra)
 *   quiet    label
 * A block whose first row is missing a required column is SKIPPED, not drawn
 * with blanks -- a half-drawn block is how a board starts lying.
 *
 * Generic by construction: no company, entity_key or id appears anywhere here.
 */
(function () {
  'use strict';

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /* A page this board is allowed to send someone to. open_href arrives from a
   * database row, so it is checked here rather than trusted: one of SILO's own
   * v2 pages, optionally with a query string, and nothing else. A row that
   * fails this is drawn WITHOUT its button instead of being dropped, because
   * the row itself is still true. */
  var HREF_OK = /^\/v2\/[A-Za-z0-9._-]+\.html(\?[A-Za-z0-9=&_.%-]*)?$/;

  var SUITES = [
    { key: 'owner',      label: 'Owner' },
    { key: 'marketing',  label: 'Marketing' },
    { key: 'finance',    label: 'Accounts payable' },
    { key: 'purchasing', label: 'Purchasing' }
  ];

  var REQUIRED = {
    lead:    ['headline', 'detail'],
    // A queue row must be able to open the record it belongs to: that is the
    // whole claim that this board is a second door and not a second version
    // of the truth. So open_label and open_href are REQUIRED, not optional.
    // tone and is_mine are not: a row with no tone is drawn plainly, and a
    // row that names nobody says so.
    queue:   ['title', 'detail', 'record', 'open_label', 'open_href'],
    numbers: ['label', 'value'],
    bars:    ['label', 'value', 'pct'],
    quiet:   ['label']
  };

  var S = {
    db: null,
    company: null,
    person: '',
    // Null until loadBlocks() has answered. Nothing may be read, cached or
    // offered as a press before then: a suite loaded with no blocks caches an
    // empty result, and the board then says "Nothing in … needs you" about a
    // suite it never read -- the false all-clear by another route.
    blocks: null,          // every block row this workspace can read
    suite: 'owner',
    data: {},              // suite -> [{ block, rows }]
    loading: {},           // suite -> true
    error: {},             // suite -> message
    failed: {},            // suite -> how many blocks could not be read
    readAt: {}             // suite -> Date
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
    if (!rows.length) return false;
    var need = REQUIRED[kind] || [];
    var first = rows[0] || {};
    for (var i = 0; i < need.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(first, need[i])) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------- loading */

  async function loadBlocks() {
    var r = await S.db
      .from('silo_board_blocks')
      .select('block_key, suite, slot, kind, title, subtitle, query')
      .order('suite')
      .order('slot');
    if (r.error) throw new Error(r.error.message || 'Could not read the board');
    S.blocks = r.data || [];
  }

  async function loadSuite(suite, force) {
    if (!S.blocks) return;
    if (S.loading[suite]) return;
    if (S.data[suite] && !force) return;
    S.loading[suite] = true;
    S.error[suite] = '';
    render();

    var mine = (S.blocks || []).filter(function (b) { return b.suite === suite; });
    var out = [];
    var failed = 0;
    try {
      var results = await Promise.all(mine.map(function (b) {
        return runBlock(b).then(
          function (rows) { return { block: b, rows: rows, failed: false }; },
          function (err) { return { block: b, rows: [], failed: true, message: err.message }; }
        );
      }));
      results.forEach(function (res) {
        if (res.failed) {
          // One block that cannot run must not take the board down with it --
          // but it must be COUNTED. "Nothing could be read" and "nothing needs
          // you" are different sentences, and a board that says the second
          // when it means the first is a false all-clear.
          failed += 1;
          if (window.console) window.console.warn('Board block failed: ' + res.block.block_key, res.message);
          return;
        }
        if (!keeps(res.block.kind, res.rows)) {
          // Not an absence: the query ran and answered with something this
          // kind cannot draw, which is a column renamed under the block. It
          // is counted and logged like a failure, or a malfunction becomes
          // indistinguishable from "there was nothing to say".
          failed += 1;
          if (window.console) {
            window.console.warn('Board block broke its own column contract: '
              + res.block.block_key + ' (' + res.block.kind + ')');
          }
          return;
        }
        out.push(res);
      });
      S.data[suite] = out;
      S.failed[suite] = failed;
      S.readAt[suite] = new Date();
    } catch (err) {
      S.error[suite] = err.message || String(err);
    } finally {
      S.loading[suite] = false;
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

  function toneClass(tone) {
    if (tone === 'neg') return 'tb-tone--neg';
    if (tone === 'warn') return 'tb-tone--warn';
    if (tone === 'pos') return 'tb-tone--pos';
    return '';
  }

  function drawLead(block, rows) {
    var row = rows[0];
    var box = el('div', 'tb-lead');
    box.appendChild(el('div', 'tb-lead-head', row.headline));
    box.appendChild(el('div', 'tb-lead-sub', row.detail));
    return box;
  }

  function drawNumbers(block, rows) {
    var band = el('div', 'tb-nums');
    rows.forEach(function (row) {
      var cell = el('div', 'tb-num');
      cell.appendChild(el('div', 'tb-num-label', row.label));
      cell.appendChild(el('div', 'tb-num-value ' + toneClass(row.tone), row.value));
      band.appendChild(cell);
    });
    return band;
  }

  function drawBars(block, rows) {
    var wrap = el('div', 'tb-bars');
    rows.forEach(function (row) {
      var line = el('div', 'tb-bar');
      line.appendChild(el('div', 'tb-bar-label', row.label));
      var track = el('div', 'tb-bar-track');
      var fill = el('div', 'tb-bar-fill ' + toneClass(row.tone));
      var pct = Number(row.pct);
      fill.style.width = (isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0) + '%';
      track.appendChild(fill);
      line.appendChild(track);
      line.appendChild(el('div', 'tb-bar-value', row.value));
      wrap.appendChild(line);
    });
    return wrap;
  }

  function drawQueue(block, rows, suiteLabel) {
    var list = el('div', 'tb-queue');
    rows.forEach(function (row) {
      var item = el('div', 'tb-row');

      var main = el('div', 'tb-row-main');
      main.appendChild(el('div', 'tb-row-title', row.title));
      main.appendChild(el('div', 'tb-row-detail', row.detail));
      if (row.record) main.appendChild(el('div', 'tb-row-record', row.record));
      item.appendChild(main);

      var side = el('div', 'tb-row-side');
      // "yours" ONLY where the record itself names this person. Everything
      // else says who it belongs to, which is the suite.
      var tag = row.is_mine === true
        ? el('span', 'tb-tag tb-tag--mine', 'yours')
        : el('span', 'tb-tag tb-tag--free', 'anyone in ' + suiteLabel.toLowerCase());
      side.appendChild(tag);

      var href = row.open_href ? String(row.open_href) : '';
      if (href && HREF_OK.test(href)) {
        var link = el('a', 'bcn-btn bcn-btn--ghost tb-open', row.open_label || 'Open');
        link.href = href;
        side.appendChild(link);
      }
      item.appendChild(side);

      if (row.tone) item.classList.add('tb-row--' + String(row.tone).replace(/[^a-z]/g, ''));
      list.appendChild(item);
    });
    return list;
  }

  function drawQuiet(block, rows) {
    return el('div', 'tb-quiet', rows[0].label);
  }

  function drawBlock(entry, suiteLabel) {
    var block = entry.block;
    var rows = entry.rows;
    var body;
    if (block.kind === 'lead') body = drawLead(block, rows);
    else if (block.kind === 'numbers') body = drawNumbers(block, rows);
    else if (block.kind === 'bars') body = drawBars(block, rows);
    else if (block.kind === 'queue') body = drawQueue(block, rows, suiteLabel);
    else if (block.kind === 'quiet') body = drawQuiet(block, rows);
    else return null;

    if (block.kind === 'quiet') return body;

    var sec = el('section', 'tb-block tb-block--' + block.kind);
    sec.setAttribute('data-block', block.block_key);
    if (block.title) {
      var head = el('div', 'tb-block-head');
      head.appendChild(el('h2', 'tb-block-title', block.title));
      if (block.subtitle) head.appendChild(el('div', 'tb-block-sub', block.subtitle));
      sec.appendChild(head);
    }
    sec.appendChild(body);
    return sec;
  }

  function clockTime(d) {
    if (!d) return '';
    var h = d.getHours();
    var m = d.getMinutes();
    var ampm = h >= 12 ? 'pm' : 'am';
    h = h % 12; if (h === 0) h = 12;
    return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
  }

  function render() {
    var root = document.getElementById('tb-root');
    if (!root) return;
    root.textContent = '';

    var suite = SUITES.filter(function (s) { return s.key === S.suite; })[0] || SUITES[0];

    // The switcher.
    var tabs = el('div', 'bcn-tabs tb-tabs');
    SUITES.forEach(function (s) {
      var b = el('button', 'bcn-tab' + (s.key === S.suite ? ' bcn-tab--active' : ''), s.label);
      b.type = 'button';
      b.setAttribute('data-suite', s.key);
      if (!S.blocks) b.disabled = true;
      b.addEventListener('click', function () {
        if (!S.blocks) return;
        if (S.suite === s.key) return;
        S.suite = s.key;
        render();
        loadSuite(s.key, false);
      });
      tabs.appendChild(b);
    });
    root.appendChild(tabs);

    // The kick line: the suite, the person, and when this was read.
    var kick = el('div', 'tb-kick');
    kick.appendChild(el('span', 'tb-kick-suite', suite.label));
    if (S.person) kick.appendChild(el('span', 'tb-kick-hello', 'hello ' + S.person));
    if (S.loading[S.suite]) kick.appendChild(el('span', 'tb-kick-read tb-kick-read--live', 'reading now'));
    else if (S.readAt[S.suite]) kick.appendChild(el('span', 'tb-kick-read', 'read ' + clockTime(S.readAt[S.suite])));
    var again = el('button', 'tb-again', 'Read again');
    again.type = 'button';
    again.id = 'tb-again';
    if (!S.blocks) again.disabled = true;
    again.addEventListener('click', function () { loadSuite(S.suite, true); });
    kick.appendChild(again);
    root.appendChild(kick);

    if (S.error[S.suite]) {
      root.appendChild(el('div', 'tb-empty', S.error[S.suite]));
      return;
    }

    var entries = S.data[S.suite];
    if (!entries) {
      if (!S.loading[S.suite]) root.appendChild(el('div', 'tb-empty', '—'));
      return;
    }
    if (!(S.blocks || []).some(function (b) { return b.suite === S.suite; })) {
      // No blocks at all for this suite: the migration has not been applied,
      // or none ship for it. Either way nothing was measured, which is not
      // the same as nothing needing attention.
      root.appendChild(el('div', 'tb-empty', 'There is no board for ' + suite.label.toLowerCase() + ' yet.'));
      root.appendChild(el('div', 'tb-foot', 'Nothing was read, so nothing here says your work is clear.'));
      return;
    }

    var drawn = 0;
    entries.forEach(function (entry) {
      var node = drawBlock(entry, suite.label);
      if (node) { root.appendChild(node); drawn++; }
    });

    var failed = S.failed[S.suite] || 0;
    if (!drawn) {
      root.appendChild(el('div', 'tb-empty', failed
        ? 'This board could not be read. ' + (failed === 1 ? 'Its one block' : 'All ' + failed + ' of its blocks')
          + ' failed; nothing here says anything about your work.'
        : 'Nothing in ' + suite.label.toLowerCase() + ' needs you.'));
    } else if (failed) {
      // Something IS drawn, so the board is not empty -- but it is not whole,
      // and a reader deciding from it should know which.
      root.appendChild(el('div', 'tb-empty', failed === 1
        ? 'One block of this board could not be read, so something is missing from it.'
        : failed + ' blocks of this board could not be read, so something is missing from it.'));
    }

    root.appendChild(el('div', 'tb-foot', 'Everyone in ' + suite.label.toLowerCase() + ' sees this same board. What you can read is what you could query yourself.'));
  }

  /* ----------------------------------------------------------------- boot */

  async function boot(opts) {
    S.db = opts.db;
    S.company = opts.company;
    S.person = opts.person || '';
    render();
    try {
      await loadBlocks();
    } catch (err) {
      S.error[S.suite] = err.message || String(err);
      render();
      return;
    }
    await loadSuite(S.suite, false);
  }

  window.SiloTodayBoard = {
    boot: boot,
    // Named for the tests, which assert the contracts rather than the pixels.
    _internals: { SUITES: SUITES, REQUIRED: REQUIRED, HREF_OK: HREF_OK, keeps: keeps, fill: fill, state: S }
  };
})();
