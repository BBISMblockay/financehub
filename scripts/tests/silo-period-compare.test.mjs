import assert from 'node:assert/strict';
import {
  equalLengthPrior, priorYear, resolveCompareRange, deltaPct, formatDelta, spanDays, addDays,
} from '../../v2/silo-period-compare.js';

assert.equal(spanDays('2026-11-11', '2026-12-10'), 30);
assert.deepEqual(equalLengthPrior('2026-11-11', '2026-12-10'), { start: '2026-10-12', end: '2026-11-10' });
assert.deepEqual(priorYear('2026-11-11', '2026-12-10'), { start: '2025-11-11', end: '2025-12-10' });
// Leap day clamps rather than rolling into March.
assert.deepEqual(priorYear('2024-02-29', '2024-02-29'), { start: '2023-02-28', end: '2023-02-28' });
assert.equal(resolveCompareRange('off', '2026-11-11', '2026-12-10'), null);
assert.deepEqual(resolveCompareRange('prior', '2026-11-11', '2026-12-10'), equalLengthPrior('2026-11-11', '2026-12-10'));
assert.deepEqual(resolveCompareRange('yoy', '2026-11-11', '2026-12-10'), priorYear('2026-11-11', '2026-12-10'));
assert.throws(() => resolveCompareRange('custom', '2026-11-11', '2026-12-10'));
assert.equal(deltaPct(110, 100), 0.1);
assert.equal(deltaPct(90, 100), -0.1);
assert.equal(deltaPct(10, 0), null);
assert.equal(formatDelta(110, 100), '▲ 10.0%');
assert.equal(formatDelta(90, 100), '▼ 10.0%');
assert.equal(formatDelta(10, 0), 'no prior');
assert.equal(addDays('2026-01-01', -1), '2025-12-31');
console.log('Period compare: equal-length prior, YoY, deltas passed');
