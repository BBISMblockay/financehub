'use strict';
// The circuit's contracts, with no browser. The ring is a DRAWING of what the
// link block measured; everything here is about it never drawing more than it
// was told.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// A recorder standing in for the DOM, so the drawing itself can be read back:
// the arc geometry and the hub's wording are claims about what was measured,
// and there is no browser fixture that joins two nodes the long way round.
const made = [];
function mk(tag) {
  const n = { tag, attrs: {}, kids: [], text: '' };
  n.setAttribute = (k, v) => { n.attrs[k] = String(v); };
  n.appendChild = (c) => { n.kids.push(c); return c; };
  n.addEventListener = () => {};
  // Element.animate, recorded: travel is a claim about where a node came from.
  n.animate = (frames, opts) => {
    const anim = { frames, opts, currentTime: 0 };
    n.anims = (n.anims || []).concat([anim]);
    return anim;
  };
  Object.defineProperty(n, 'textContent', { set(v) { n.text = String(v); }, get() { return n.text; } });
  made.push(n);
  return n;
}
const flat = (n, out = []) => { out.push(n); n.kids.forEach((k) => flat(k, out)); return out; };
const window = {};
// A clock the test moves by hand, so a move "still in the air" is a fact the
// test sets rather than a race it hopes to win.
let now = 1000;
vm.runInNewContext(
  fs.readFileSync(path.resolve(__dirname, '../../today-circuit.js'), 'utf8'),
  { window, document: { createElementNS: (_ns, tag) => mk(tag) }, performance: { now: () => now } });

const api = window.SiloTodayCircuit;
assert.ok(api && api.draw, 'the circuit needs a draw');
const { STATES, RANK, MIN_NODES, MARK_MAX, wires, nodeStates, stateOf, counts, at } = api._internals;

// ------------------------------------------------------- the three states
// A wire may say three things and no more. A state this file does not know is
// drawn as an ordinary hand-off: an unknown word must never become a fault
// the reader then acts on.
assert.equal(Object.keys(STATES).sort().join(','), 'break,flow,weak');
assert.equal(stateOf('break'), 'break');
assert.equal(stateOf('BREAK'), 'break');
assert.equal(stateOf('catastrophe'), 'flow');
assert.equal(stateOf(null), 'flow');
assert.equal(stateOf(undefined), 'flow');

const nodes = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];

// ------------------------------------------------- a wire to nothing is cut
// from_key and to_key arrive from a table row. A link naming a block that is
// not on this ring would draw a hand-off between two things the reader cannot
// see, so it is dropped rather than drawn to an edge of the canvas.
const w = wires(nodes, [
  { from_key: 'a', to_key: 'b', state: 'break', mark: 'nothing arrived' },
  { from_key: 'b', to_key: 'zz', state: 'break', mark: 'to a block that is not here' },
  { from_key: 'qq', to_key: 'c', state: 'break', mark: 'from a block that is not here' },
  { from_key: 'c', to_key: 'c', state: 'break', mark: 'to itself' },
  { from_key: 'b', to_key: 'c', state: 'weak', mark: null },
]);
assert.equal(w.length, 2, 'only the two wires between blocks on the ring survive');
assert.equal(w[0].state, 'break');
assert.equal(w[1].state, 'weak');

// A mark is drawn ON the wire, so it is cut to something that fits rather
// than allowed to run across the ring.
const long = wires(nodes, [{ from_key: 'a', to_key: 'b', state: 'break', mark: 'x'.repeat(400) }]);
assert.equal(long[0].mark.length, MARK_MAX);
assert.ok(MARK_MAX <= 80, 'a mark has to sit on a wire');

// -------------------------------------------- a node is never worse than its wires
// The node states are DERIVED, never declared: a node is as bad as the worst
// hand-off touching it and no worse, so the ring cannot claim a condition no
// query measured.
const st = nodeStates(nodes, wires(nodes, [
  { from_key: 'a', to_key: 'b', state: 'weak' },
  { from_key: 'b', to_key: 'c', state: 'break' },
]));
assert.equal(st.join(','), 'weak,break,break');
assert.ok(RANK.break > RANK.weak && RANK.weak > RANK.flow);

const quiet = nodeStates(nodes, wires(nodes, [{ from_key: 'a', to_key: 'b', state: 'flow' }]));
assert.equal(quiet.join(','), 'flow,flow,flow', 'nothing measured means nothing is lit');

// ------------------------------------------------------- it refuses to draw
// Two nodes are not a loop, and a ring with no measured hand-off would be a
// picture of a circuit nobody checked.
assert.equal(api.draw({ nodes: [{ key: 'a' }, { key: 'b' }], links: [{ from_key: 'a', to_key: 'b', state: 'flow' }] }),
  null, 'fewer than three nodes is not a loop');
assert.ok(MIN_NODES >= 3);
assert.equal(api.draw({ nodes: nodes, links: [] }), null, 'no measured hand-off, no ring');
assert.equal(api.draw({ nodes: nodes, links: [{ from_key: 'a', to_key: 'nope', state: 'break' }] }), null,
  'links that all name blocks off the ring draw nothing');

// --------------------------------------------------------------- the counts
const c = counts(wires(nodes, [
  { from_key: 'a', to_key: 'b', state: 'break' },
  { from_key: 'b', to_key: 'c', state: 'flow' },
]));
assert.equal(c.break, 1);
assert.equal(c.flow, 1);
assert.equal(c.weak, 0);

// ---------------------------------------------------------- the ring itself
// Positions go round once, in order, and the first node sits at the top.
const p0 = at(0, 4);
const p2 = at(2, 4);
assert.ok(Math.abs(p0.x - p2.x) < 0.01, 'opposite nodes share a centre line');
assert.ok(p0.y < p2.y, 'the first node is at the top');

// ------------------------------------------- the drawing reads back honestly
// from_key and to_key are TABLE ROWS, so a future migration may join any two
// nodes in either direction. The arc is derived from the step around the ring
// rather than assuming one slot forwards.
const four = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }];
const svg = api.draw({
  nodes: four,
  links: [
    { from_key: 'a', to_key: 'b', state: 'flow', mark: null },
    { from_key: 'b', to_key: 'c', state: 'flow', mark: null },
    { from_key: 'a', to_key: 'd', state: 'break', mark: 'joined the long way round' },
  ],
});
assert.ok(svg, 'four nodes and three measured hand-offs draw');
assert.equal(svg.attrs.role, 'group', 'not an image: the nodes inside are buttons');
const arcs = flat(svg).filter((n) => n.tag === 'path');
assert.equal(arcs.length, 3);
const farArc = arcs.find((a) => a.attrs['data-link'] === 'a>d');
assert.equal(farArc.attrs.d.split(' A ')[1].split(' ')[3], '1',
  'three quarters of the way round the ring is drawn as the large arc');
assert.equal(arcs.find((a) => a.attrs['data-link'] === 'a>b').attrs.d.split(' A ')[1].split(' ')[3], '0',
  'and one slot along is not');
// Its label sits on the wire it belongs to: the midpoint of the step, not of
// one assumed slot.
const plate = flat(svg).find((n) => n.tag === 'rect' && Number(n.attrs.height) === 18);
const midX = Number(plate.attrs.x) + (Number(plate.attrs.width) / 2);
assert.ok(Math.abs(midX - at(1.5, 4).x) < 0.5, 'the mark is drawn at the middle of its own wire');
// 10px IBM Plex Mono with .06em tracking measures 6.62px a character.
assert.ok(Number(plate.attrs.width) >= ('joined the long way round'.length * 6.6) + 18,
  'the plate behind the mark is wide enough for the mark');

// A hand-off the ring could not draw is counted IN THE MIDDLE, where the
// verdict is. Otherwise two clean wires print "closes" over an all-clear
// nobody measured.
const partial = api.draw({
  nodes: four,
  links: [
    { from_key: 'a', to_key: 'b', state: 'flow', mark: null },
    { from_key: 'b', to_key: 'c', state: 'flow', mark: null },
    { from_key: 'c', to_key: 'gone', state: 'break', mark: 'to a check that could not be read' },
  ],
});
const hub = flat(partial).filter((n) => n.tag === 'text').map((n) => n.text).join(' | ');
assert.ok(!hub.includes('closes'), 'a ring with an unread hand-off does not say the loop closes');
assert.ok(hub.includes('NOT ALL READ') && hub.includes('2 of 3 hand-offs read'),
  'it says how many it read, and of how many');

// ------------------------------------------------------------ the travel
// Blake, 2026-12-12: "make morphing generative cool and legit". An area that is
// on two loops keeps its node, and the node MOVES to its new slot.
const { TRAVEL_MS } = api._internals;
const nodeOf = (drawn, travelKey) => flat(drawn).find((n) => n.tag === 'g' && n.attrs['data-travel'] === travelKey);
const xy = (n) => n.attrs.transform.match(/translate\(([-\d.]+),([-\d.]+)\)/).slice(1).map(Number);
const ring = (keys) => keys.map((k) => ({ key: 'chk.' + k, travel: k, label: k }));
const loopOf = (keys) => keys.map((k, i) => ({
  from_key: 'chk.' + k, to_key: 'chk.' + keys[(i + 1) % keys.length], state: 'flow', mark: null }));

const owner = ['launches', 'stock', 'ap', 'cost'];
const exec = ['ap', 'cash', 'orders', 'cost'];
const d1 = api.draw({ nodes: ring(owner), links: loopOf(owner) });
const apWas = xy(nodeOf(d1, 'ap'));
assert.equal((nodeOf(d1, 'ap').anims || []).length, 0, 'nothing travels on the first drawing: there is nowhere to come from');

now += 5000;
const d2 = api.draw({ nodes: ring(exec), links: loopOf(exec) });
const apNode = nodeOf(d2, 'ap');
const apNow = xy(apNode);
assert.notDeepEqual(apNow, apWas, 'money owed sits in a different slot on the second loop');
assert.equal((apNode.anims || []).length, 1, 'and it travels there');
const kf = apNode.anims[0].frames;
const nums = (t) => t.match(/translate\(([-\d.]+)px,([-\d.]+)px\)/).slice(1).map(Number);
// ABSOLUTE keyframes: while the animation runs it overrides the transform
// attribute, so a keyframe holding only the offset would start the node from
// the middle of the drawing.
assert.deepEqual(nums(kf[0].transform), apWas, 'it starts from exactly where it was drawn');
assert.deepEqual(nums(kf[1].transform), apNow, 'and ends exactly where it belongs');
assert.equal(apNode.anims[0].opts.duration, TRAVEL_MS);
assert.equal((nodeOf(d2, 'cash').anims || []).length, 0,
  'an area new to this loop is drawn in place, with no travel invented for it');
assert.equal((nodeOf(d2, 'cost').anims || []).length, 0,
  'and an area in the same slot on both loops does not move');

// The board redraws on every answer, so a node is redrawn MID-MOVE. It picks
// the same move up where it had got to, rather than landing early.
now += 300;
const d3 = api.draw({ nodes: ring(exec), links: loopOf(exec) });
const mid = nodeOf(d3, 'ap').anims || [];
assert.equal(mid.length, 1, 'a node redrawn mid-move is still moving');
assert.deepEqual(nums(mid[0].frames[0].transform), apWas, 'from the same place it set out from');
assert.equal(mid[0].currentTime, 300, 'and 300ms into the same move, not starting again');

// Once the move has finished, a redraw is just a drawing.
now += TRAVEL_MS;
const d4 = api.draw({ nodes: ring(exec), links: loopOf(exec) });
assert.equal((nodeOf(d4, 'ap').anims || []).length, 0, 'a landed node does not move again');

console.log('today-circuit: contracts hold');
