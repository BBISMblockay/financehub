/* Today -- ONE JOB, answered before you got here, with its evidence openable.
 *
 * WHY THIS REPLACED THE SUITE TABS. Blake, 2026-12-11, on the board PR 1
 * shipped: "This page looks like just suite department lists. Not great. Or
 * even close to our plan." The tabs were the failure, not the contents: the
 * whole premise of v4 is that you should not have to decide whether "can we
 * still run the next launch?" is a Marketing, Buying or Finance question --
 * it is all three -- and a tab strip makes you decide that before you read
 * anything. So this page asks one question, answers it with a decision and a
 * trade-off, and numbers the evidence underneath.
 *
 * WHAT MAKES A CLAIM CHECKABLE. Every evidence row carries the query that
 * produced it and the rows it returned, openable where it sits. A claim you
 * cannot open is a claim you have to trust, and this page is meant to be read
 * by somebody deciding whether to run a launch.
 *
 * WHERE EVERY WORD COMES FROM. public.silo_board_jobs (the question) and
 * public.silo_board_blocks (the decision, the evidence, what moved), migration
 * 20261211200000. One declared SELECT per block, written only by a migration,
 * run here through `chat_run_readonly_query` (SECURITY INVOKER, SELECT-only),
 * so RLS is the tenant boundary exactly as on every other page and the page
 * costs no model call at all. Nothing here is generated, and nothing writes.
 *
 * WHAT IT STILL REFUSES TO DO. It offers no action: there is no write path for
 * this board yet, and a button that only opens a drawer is a worse answer than
 * a link into the page that owns the work. It does not restate a number in
 * different words from the page that owns it. And it does not report an
 * all-clear it did not measure: a block that fails, or answers with columns
 * its kind cannot draw, is COUNTED and said out loud.
 *
 * COLUMN CONTRACTS. The kind fixes the columns:
 *   decision  headline, tradeoff
 *   evidence  claim                        (detail extra)
 *   moved     label, value                 (note extra)
 *   quiet     label
 * A block whose first row is missing a required column is counted as broken,
 * not drawn with blanks -- a half-drawn block is how a board starts lying.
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
   * the claim itself is still true. */
  var HREF_OK = /^\/v2\/[A-Za-z0-9._-]+\.html(\?[A-Za-z0-9=&_.%-]*)?$/;

  var REQUIRED = {
    decision: ['headline', 'tradeoff'],
    evidence: ['claim'],
    moved:    ['label', 'value'],
    quiet:    ['label']
  };

  /* The order the page draws, whatever order the rows arrive in. A kind this
   * page does not know (the four PR 1 suite kinds, or one added later by a
   * migration this file has not caught up with) is not drawn at all -- and
   * because it is never drawn it is never counted as read either. */
  var ORDER = ['decision', 'evidence', 'moved', 'quiet'];

  var S = {
    db: null,
    company: null,
    person: '',
    jobs: null,            // null until read; [] means none ship for this workspace
    job: null,             // the job_key being shown
    blocks: null,          // every block row this workspace can read, any job
    entries: {},           // job_key -> [{ block, rows, failed, broken }]
    loading: {},           // job_key -> true
    error: {},             // job_key -> message
    readAt: {},            // job_key -> Date
    open: {}               // block_key -> true  (its dock is open)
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
    if (!rows.length) return false;
    var need = REQUIRED[kind] || [];
    var first = rows[0] || {};
    for (var i = 0; i < need.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(first, need[i])) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------- loading */

  async function loadJobs() {
    var jobs = await S.db
      .from('silo_board_jobs')
      .select('job_key, question, slot')
      .order('slot');
    if (jobs.error) throw new Error(jobs.error.message || 'Could not read the board');
    var blocks = await S.db
      .from('silo_board_blocks')
      .select('block_key, job_key, slot, kind, title, subtitle, query')
      .not('job_key', 'is', null)
      .order('slot');
    if (blocks.error) throw new Error(blocks.error.message || 'Could not read the board');
    S.jobs = jobs.data || [];
    S.blocks = blocks.data || [];
    if (!S.job && S.jobs.length) S.job = S.jobs[0].job_key;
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
    render();

    var mine = blocksOf(jobKey);
    try {
      var results = await Promise.all(mine.map(function (b) {
        return runBlock(b).then(
          function (rows) { return { block: b, rows: rows, failed: false, broken: false }; },
          function (err) { return { block: b, rows: [], failed: true, broken: false, message: err.message }; }
        );
      }));
      results.forEach(function (res) {
        if (res.failed) {
          if (window.console) window.console.warn('Board block failed: ' + res.block.block_key, res.message);
          return;
        }
        if (!keeps(res.block.kind, res.rows)) {
          // The query ran and answered with something this kind cannot draw,
          // which is a column renamed under the block. Counted and logged like
          // a failure, or a malfunction becomes indistinguishable from "there
          // was nothing to say".
          res.broken = true;
          if (window.console) {
            window.console.warn('Board block broke its own column contract: '
              + res.block.block_key + ' (' + res.block.kind + ')');
          }
        }
      });
      S.entries[jobKey] = results;
      S.readAt[jobKey] = new Date();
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

  function cellText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }

  /* The dock: the block's own query and the rows it returned, where the claim
   * sits. This is the whole difference between a page that tells you something
   * and a page you can check. */
  function drawDock(entry) {
    var dock = el('div', 'tb-dock');
    dock.setAttribute('data-dock', entry.block.block_key);

    var qhead = el('div', 'tb-dock-head', 'The query it ran');
    dock.appendChild(qhead);
    dock.appendChild(el('pre', 'tb-dock-sql bcn-mono', shown(entry.block.query)));

    var rows = entry.rows || [];
    dock.appendChild(el('div', 'tb-dock-head', rows.length === 1
      ? 'The row it returned'
      : 'The ' + rows.length + ' rows it returned'));

    if (!rows.length) {
      dock.appendChild(el('div', 'tb-dock-empty', 'It returned nothing.'));
      return dock;
    }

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
    return dock;
  }

  function drawDecision(entry) {
    var row = entry.rows[0];
    var box = el('section', 'tb-decision');
    box.setAttribute('data-block', entry.block.block_key);
    box.appendChild(el('h2', 'tb-decision-head', row.headline));
    box.appendChild(el('div', 'tb-decision-trade', row.tradeoff));
    var acts = el('div', 'tb-acts');
    acts.appendChild(sourceChip(entry));
    var link = openLink(row);
    if (link) acts.appendChild(link);
    box.appendChild(acts);
    if (S.open[entry.block.block_key]) box.appendChild(drawDock(entry));
    return box;
  }

  /* The page that OWNS the work. v4 is a second door, never a replacement, so
   * a claim says which page holds the record behind it and goes there. The
   * href is matched, not trusted: it arrives from a table row. */
  function openLink(row) {
    var href = row && row.open_href ? String(row.open_href) : '';
    if (!href || !HREF_OK.test(href)) return null;
    var link = el('a', 'bcn-btn bcn-btn--ghost tb-open', row.open_label || 'Open');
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

  function drawEvidence(entry, n) {
    var row = entry.rows[0];
    var sec = el('section', 'tb-ev');
    sec.setAttribute('data-block', entry.block.block_key);

    var num = el('div', 'tb-ev-num bcn-mono', String(n));
    sec.appendChild(num);

    var main = el('div', 'tb-ev-main');
    if (entry.block.title) main.appendChild(el('div', 'tb-ev-label', entry.block.title));
    main.appendChild(el('div', 'tb-ev-claim', row.claim));
    if (row.detail) main.appendChild(el('div', 'tb-ev-detail', row.detail));
    var acts = el('div', 'tb-acts');
    acts.appendChild(sourceChip(entry));
    var link = openLink(row);
    if (link) acts.appendChild(link);
    main.appendChild(acts);
    if (S.open[entry.block.block_key]) main.appendChild(drawDock(entry));
    sec.appendChild(main);
    return sec;
  }

  function drawMoved(entry) {
    var sec = el('section', 'tb-moved');
    sec.setAttribute('data-block', entry.block.block_key);
    if (entry.block.title) sec.appendChild(el('div', 'tb-moved-head', entry.block.title));
    var band = el('div', 'tb-moved-band');
    entry.rows.forEach(function (row) {
      var cell = el('div', 'tb-moved-cell');
      cell.appendChild(el('div', 'tb-moved-label', row.label));
      cell.appendChild(el('div', 'tb-moved-value bcn-mono', row.value));
      if (row.note) cell.appendChild(el('div', 'tb-moved-note', row.note));
      band.appendChild(cell);
    });
    sec.appendChild(band);
    sec.appendChild(sourceChip(entry));
    if (S.open[entry.block.block_key]) sec.appendChild(drawDock(entry));
    return sec;
  }

  /* The trace strip: one pill per block of the job, so the page says what it
   * looked at before you read a word of what it concluded. A pill is lit only
   * when that block actually answered. */
  function drawTrace(entries, loading) {
    var strip = el('div', 'tb-trace');
    entries.forEach(function (entry) {
      var state = loading ? 'live' : (entry.failed || entry.broken ? 'bad' : 'ok');
      var label = entry.block.title
        || (entry.block.kind === 'decision' ? 'the decision'
            : entry.block.kind === 'quiet' ? 'everything else' : entry.block.kind);
      var pill = el('span', 'tb-pill tb-pill--' + state, label);
      pill.setAttribute('data-pill', entry.block.block_key);
      strip.appendChild(pill);
    });
    return strip;
  }

  function clockTime(d) {
    if (!d) return '';
    var h = d.getHours();
    var m = d.getMinutes();
    var ampm = h >= 12 ? 'pm' : 'am';
    h = h % 12; if (h === 0) h = 12;
    return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
  }

  function currentJob() {
    var jobs = S.jobs || [];
    for (var i = 0; i < jobs.length; i++) if (jobs[i].job_key === S.job) return jobs[i];
    return jobs[0] || null;
  }

  function render() {
    var root = document.getElementById('tb-root');
    if (!root) return;
    root.textContent = '';

    var job = currentJob();

    // More than one job ships: the questions are a switcher, never a
    // department menu. One job ships today, so nothing is drawn.
    if ((S.jobs || []).length > 1) {
      var tabs = el('div', 'bcn-tabs tb-tabs');
      S.jobs.forEach(function (j) {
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
    if (S.loading[jobKey]) kick.appendChild(el('span', 'tb-kick-read tb-kick-read--live', 'looking now'));
    else if (S.readAt[jobKey]) kick.appendChild(el('span', 'tb-kick-read', 'looked at ' + clockTime(S.readAt[jobKey])));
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
    if (!entries) {
      if (!S.loading[jobKey]) root.appendChild(el('div', 'tb-empty', '—'));
      return;
    }

    if (!blocksOf(jobKey).length) {
      // No blocks at all: the migration has not been applied, or none ship.
      // Either way nothing was measured, which is not the same as nothing
      // needing attention.
      root.appendChild(el('div', 'tb-empty', 'There is nothing behind this question yet.'));
      root.appendChild(el('div', 'tb-foot', 'Nothing was looked at, so nothing here says your work is clear.'));
      return;
    }

    root.appendChild(drawTrace(entries, !!S.loading[jobKey]));

    var drawn = 0;
    var broke = 0;
    var evidence = 0;
    entries.forEach(function (entry) {
      if (entry.failed || entry.broken) { broke += 1; return; }
      var node = null;
      if (entry.block.kind === 'decision') node = drawDecision(entry);
      else if (entry.block.kind === 'evidence') { evidence += 1; node = drawEvidence(entry, evidence); }
      else if (entry.block.kind === 'moved') node = drawMoved(entry);
      else if (entry.block.kind === 'quiet') node = el('div', 'tb-quiet', entry.rows[0].label);
      if (node) { root.appendChild(node); drawn += 1; }
    });

    if (!drawn) {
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
    await loadJob(S.job, false);
  }

  window.SiloTodayBoard = {
    boot: boot,
    // Named for the tests, which assert the contracts rather than the pixels.
    _internals: {
      REQUIRED: REQUIRED, ORDER: ORDER, HREF_OK: HREF_OK, keeps: keeps, fill: fill, shown: shown,
      blocksOf: blocksOf, state: S
    }
  };
})();
