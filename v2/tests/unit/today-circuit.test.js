'use strict';
// The circuit's contracts, with no browser. The ring is a DRAWING of what the
// link block measured; everything here is about it never drawing more than it
// was told.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(
  fs.readFileSync(path.resolve(__dirname, '../../today-circuit.js'), 'utf8'),
  { window, document: { createElementNS: () => ({ setAttribute() {}, appendChild() {}, addEventListener() {} }) } });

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

console.log('today-circuit: contracts hold');
