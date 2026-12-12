/* The circuit: Today's checks drawn as the loop they belong to, with the
 * breaks marked ON the wires between them.
 *
 * WHY THIS EXISTS. Blake, 2026-12-11, three times over: "still too list",
 * "its like a task list versus filling the loop or closing a gap", "you still
 * in list mode". A numbered column of findings reads as work to get through.
 * The business it describes is a loop -- the launch record hands to stock,
 * stock to the promo, the promo to cost, cost to what is owed, what is owed to
 * the bank, the bank back to the record -- and the useful thing to see is
 * WHERE THAT LOOP IS BROKEN. So the same answered blocks are drawn as nodes on
 * a ring, and the state of each hand-off is drawn on the wire that carries it.
 *
 * NOTHING HERE DECIDES ANYTHING. The nodes are the evidence blocks the board
 * already ran; the state of every wire comes from a declared query of kind
 * `link` (migration 20261212020000), measured on the workspace's own rows, not
 * inferred in this file. A node's own state is the worst of the wires touching
 * it, so a node can never claim a condition no query measured. With no link
 * block, or fewer than three answered nodes, this draws nothing and the page
 * falls back to the numbered evidence it has always drawn.
 *
 * Generic by construction: no company, entity_key or id appears here.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  /* The only states a wire may carry. A link row with anything else is drawn
   * as an ordinary hand-off rather than silently invented into a fault. */
  var STATES = { flow: 1, weak: 1, 'break': 1 };
  var RANK = { flow: 0, weak: 1, 'break': 2 };

  var VB_W = 1000;
  var VB_H = 560;
  var CX = 500;
  var CY = 268;
  var RX = 374;
  var RY = 196;
  var NODE_H = 52;
  var MIN_NODES = 3;
  var MARK_MAX = 60;

  function el(tag, attrs, text) {
    var n = document.createElementNS(NS, tag);
    if (attrs) { for (var k in attrs) { if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]); } }
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function at(i, n) {
    var a = (-Math.PI / 2) + ((i / n) * Math.PI * 2);
    return { x: CX + (RX * Math.cos(a)), y: CY + (RY * Math.sin(a)) };
  }

  function stateOf(v) {
    var s = String(v == null ? '' : v).toLowerCase();
    return Object.prototype.hasOwnProperty.call(STATES, s) ? s : 'flow';
  }

  /** The wires, in ring order, between nodes this page actually drew.
   *  A link naming a node that is not on the ring is dropped: it would
   *  otherwise draw a hand-off between two things the reader cannot see. */
  function wires(nodes, links) {
    var ix = {};
    nodes.forEach(function (nd, i) { ix[nd.key] = i; });
    var out = [];
    (links || []).forEach(function (row) {
      var a = ix[String(row.from_key)];
      var b = ix[String(row.to_key)];
      if (a === undefined || b === undefined || a === b) return;
      var mark = row.mark == null ? '' : String(row.mark);
      out.push({
        a: a,
        b: b,
        state: stateOf(row.state),
        mark: mark.length > MARK_MAX ? mark.slice(0, MARK_MAX) : mark
      });
    });
    return out;
  }

  /** A node is as bad as the worst wire touching it, and never worse. */
  function nodeStates(nodes, ws) {
    var st = nodes.map(function () { return 'flow'; });
    ws.forEach(function (w) {
      if (RANK[w.state] > RANK[st[w.a]]) st[w.a] = w.state;
      if (RANK[w.state] > RANK[st[w.b]]) st[w.b] = w.state;
    });
    return st;
  }

  function counts(ws) {
    var c = { 'break': 0, weak: 0, flow: 0 };
    ws.forEach(function (w) { c[w.state] += 1; });
    return c;
  }

  function draw(opts) {
    var nodes = (opts && opts.nodes) || [];
    var links = (opts && opts.links) || [];
    if (nodes.length < MIN_NODES) return null;
    var ws = wires(nodes, links);
    if (!ws.length) return null;

    var svg = el('svg', {
      'class': 'tc-cv',
      viewBox: '0 0 ' + VB_W + ' ' + VB_H,
      /* NOT role="img": a browser prunes the subtree of an image, and the
       * nodes inside are real buttons. Above 861px the numbered evidence is
       * display:none, so this drawing is the only path to the claims. */
      role: 'group',
      'aria-label': 'The checks on this job, drawn as the loop they belong to'
    });

    var n = nodes.length;
    var pts = nodes.map(function (_, i) { return at(i, n); });
    var st = nodeStates(nodes, ws);

    var arcs = el('g', { 'class': 'tc-arcs' });
    ws.forEach(function (w) {
      var p1 = pts[w.a];
      var p2 = pts[w.b];
      /* The hand-offs that ship join ring-adjacent nodes, but from_key and
       * to_key are TABLE ROWS: a future row may join any two nodes, in either
       * direction. So the step is measured forwards around the ring and the
       * large-arc flag is derived from it, rather than assuming one slot. */
      var step = (((w.b - w.a) % n) + n) % n;
      arcs.appendChild(el('path', {
        'class': 'tc-arc tc-arc--' + w.state,
        'data-link': nodes[w.a].key + '>' + nodes[w.b].key,
        d: 'M ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1)
           + ' A ' + RX + ' ' + RY + ' 0 ' + (step * 2 > n ? 1 : 0) + ' 1 '
           + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1)
      }));
      if (!w.mark || w.state === 'flow') return;
      var mid = at(w.a + (step / 2), n);
      var g = el('g', { 'class': 'tc-mark tc-mark--' + w.state });
      /* 10px IBM Plex Mono, uppercased, with .06em tracking, measures 6.62px
       * a character in Chromium. 5.7 left a 60-character mark hanging over
       * the dashes it sits on. */
      var width = (w.mark.length * 6.8) + 18;
      g.appendChild(el('rect', { x: mid.x - (width / 2), y: mid.y - 9, width: width, height: 18, rx: 4 }));
      g.appendChild(el('text', { x: mid.x, y: mid.y + 4, 'text-anchor': 'middle' }, w.mark));
      arcs.appendChild(g);
    });
    svg.appendChild(arcs);

    var c = counts(ws);
    /* A hand-off whose endpoint check failed, timed out or was renamed is
     * DROPPED by wires(), and a drawing that then prints "closes" would be
     * claiming an all-clear nobody measured. So the drop is counted in the
     * middle of the ring, where the verdict is, and not only in the footer. */
    var dropped = Math.max(0, (links || []).length - ws.length);
    var hub = el('g', { 'class': 'tc-hub' });
    hub.appendChild(el('text', { x: CX, y: CY - 22, 'text-anchor': 'middle', 'class': 'tc-hub-k' },
      c['break'] ? 'THE BREAK' : c.weak ? 'WHERE IT IS THIN' : dropped ? 'NOT ALL READ' : 'THE LOOP'));
    hub.appendChild(el('text', { x: CX, y: CY + 10, 'text-anchor': 'middle', 'class': 'tc-hub-n' },
      c['break'] ? (c['break'] + (c['break'] === 1 ? ' break' : ' breaks'))
                 : c.weak ? (c.weak + (c.weak === 1 ? ' thin hand-off' : ' thin hand-offs'))
                 : dropped ? (dropped + (dropped === 1 ? ' hand-off unread' : ' hand-offs unread'))
                 : 'closes'));
    hub.appendChild(el('text', { x: CX, y: CY + 32, 'text-anchor': 'middle', 'class': 'tc-hub-s' },
      dropped ? (ws.length + ' of ' + (links || []).length + ' hand-offs read')
              : (ws.length + ' hand-offs read')));
    svg.appendChild(hub);

    var gs = el('g', { 'class': 'tc-nodes' });
    nodes.forEach(function (nd, i) {
      var p = pts[i];
      var label = String(nd.label || '');
      var w = Math.max(150, (label.length * 8.2) + 56);
      var cls = 'tc-node tc-node--' + st[i]
        + (nd.pending ? ' tc-node--live' : '')
        + (nd.moved ? ' tc-node--moved' : '')
        + (nd.key === opts.selected ? ' tc-node--sel' : '');
      var g = el('g', {
        'class': cls,
        'data-node': nd.key,
        transform: 'translate(' + (p.x - (w / 2)).toFixed(1) + ',' + (p.y - (NODE_H / 2)).toFixed(1) + ')',
        tabindex: '0',
        role: 'button',
        'aria-label': label + (nd.moved ? ', moved since you last looked' : ''),
        'aria-pressed': nd.key === opts.selected ? 'true' : 'false'
      });
      g.appendChild(el('rect', { x: 0, y: 0, width: w, height: NODE_H, rx: 12 }));
      g.appendChild(el('circle', { cx: 16, cy: NODE_H / 2, r: 3.6, 'class': 'tc-led' }));
      g.appendChild(el('text', { x: 30, y: nd.moved ? 22 : 31, 'class': 'tc-node-nm' }, label));
      if (nd.moved) g.appendChild(el('text', { x: 30, y: 38, 'class': 'tc-node-moved' }, 'moved since you last looked'));
      if (typeof opts.onPick === 'function') {
        g.addEventListener('click', function () { opts.onPick(nd.key); });
        g.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); opts.onPick(nd.key); }
        });
      }
      gs.appendChild(g);
    });
    svg.appendChild(gs);

    return svg;
  }

  window.SiloTodayCircuit = {
    draw: draw,
    _internals: {
      STATES: STATES, RANK: RANK, MIN_NODES: MIN_NODES, MARK_MAX: MARK_MAX,
      wires: wires, nodeStates: nodeStates, stateOf: stateOf, counts: counts, at: at
    }
  };
})();
