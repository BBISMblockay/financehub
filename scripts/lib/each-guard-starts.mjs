// Where each guard of a sweep starts its suite, and which shard runs it.
//
//   each-guard-starts.mjs share <starts.json> <shard> <shards> <guard>...   this shard's guards
//   each-guard-starts.mjs of <starts.json> <guard>...                       "<guard> <start>" a line
//
// The file lists, per start, the guards caught there. A guard it does not name
// starts at 0, the plain order: the file only saves time, so it can be behind.
// A start is never split over two shards: each start a shard uses costs it a
// round of unmutated controls.
import { readFileSync } from 'node:fs';

const [mode, file, ...rest] = process.argv.slice(2);
const starts = new Map();
for (const [start, names] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
  if (!/^\d+$/.test(start)) throw new Error(`${file}: ${start} is not a start`);
  for (const name of names.split(' ')) {
    if (starts.has(name)) throw new Error(`${file}: ${name} is listed twice`);
    starts.set(name, Number(start));
  }
}
const at = (name) => starts.get(name) ?? 0;
if (mode === 'of') {
  for (const name of rest) console.log(`${name} ${at(name)}`);
} else if (mode === 'share') {
  const [shard, shards] = rest.splice(0, 2).map(Number);
  if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 0 && shard < shards)) throw new Error(`no shard ${shard} of ${shards}`);
  const groups = [...new Set(rest.map(at))].sort((a, b) => a - b).map((start) => rest.filter((name) => at(name) === start));
  if (groups.length < shards) throw new Error(`${groups.length} starts cannot fill ${shards} shards`);
  // Neighbouring starts, dealt whole, with the shards as even as that allows.
  const deal = (from, left) => {
    if (left === 1) { const all = groups.slice(from).flat(); return { cost: all.length ** 2, shares: [all] }; }
    let best;
    for (let to = from + 1; to <= groups.length - left + 1; to += 1) {
      const mine = groups.slice(from, to).flat();
      const rest = deal(to, left - 1);
      const cost = mine.length ** 2 + rest.cost;
      if (!best || cost < best.cost) best = { cost, shares: [mine, ...rest.shares] };
    }
    return best;
  };
  console.log(deal(0, shards).shares[shard].join(' '));
} else throw new Error(`unknown mode ${mode}`);
