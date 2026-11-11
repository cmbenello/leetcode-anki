// Run with:  node tests/mistakes.test.js
// What tripped you up, and how often you get it right first time.
import assert from 'node:assert/strict';
import { accuracy, MISTAKES, MISTAKE_BY_KEY, DEFAULT_WATCH } from '../extension/lib/mistakes.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const NOW = Date.UTC(2026, 10, 11, 12), DAY = 864e5;
const a = (daysAgo, fails, extra = {}) => ({ ts: NOW - daysAgo * DAY, correct: 1, fails, failedRuns: 0, ...extra });

test('six kinds, four of them careless; every one has a tip', () => {
  assert.equal(MISTAKES.length, 6);
  assert.deepEqual(MISTAKES.filter(m => m.careless).map(m => m.key), ['bounds', 'edge', 'misread', 'typo']);
  assert.ok(MISTAKES.every(m => m.tip && m.label));
  assert.ok(DEFAULT_WATCH.every(k => MISTAKE_BY_KEY[k].careless));
});

test('first try: Accepted with no wrong submission, this week against the week before', () => {
  const r = accuracy([a(1, 0), a(2, 0), a(3, 1), a(6, 0), a(9, 2), a(10, 0), { ts: NOW - DAY, correct: 0, fails: 3 },
                      a(2, null), a(4, 0, { failedRuns: 2 })], { now: NOW });
  assert.deepEqual(r.week, { solves: 5, firstTry: 4, rate: 0.8 }, 'unknown fails left out; a failed Run you caught still counts as first try');
  assert.deepEqual(r.prev, { solves: 2, firstTry: 1, rate: 0.5 });
  assert.equal(accuracy([], { now: NOW }).week.rate, null);
});

test('what tripped you up: the last 30 days, most first; misses you didn\'t tag are counted', () => {
  const r = accuracy([a(1, 1, { mistake: 'edge' }), a(2, 1, { mistake: 'edge' }), a(3, 0, { failedRuns: 1, mistake: 'bounds' }),
                      a(5, 2, { mistake: 'idea' }), a(6, 1), a(40, 1, { mistake: 'typo' }), a(7, 1, { mistake: 'made-up' })], { now: NOW });
  assert.deepEqual(r.mistakes.map(m => [m.key, m.n]), [['edge', 2], ['bounds', 1], ['idea', 1]]);
  assert.equal(r.careless, 3);
  assert.deepEqual(r.month, { solves: 6, misses: 6, tagged: 4 });
});

test('the check before submitting: your two usual careless slips, else the classic two', () => {
  const mine = accuracy([a(1, 1, { mistake: 'misread' }), a(20, 1, { mistake: 'misread' }), a(50, 1, { mistake: 'typo' }),
                         a(3, 1, { mistake: 'typo' }), a(4, 1, { mistake: 'typo' }), a(5, 1, { mistake: 'idea' }),
                         a(6, 1, { mistake: 'idea' }), a(8, 1, { mistake: 'edge' })], { now: NOW });
  assert.equal(mine.usual, true);
  assert.deepEqual(mine.watch.map(w => [w.key, w.n]), [['typo', 3], ['misread', 2]], 'careless only, at least twice, 60 days');
  assert.ok(mine.watch[0].tip);
  const fresh = accuracy([a(1, 1, { mistake: 'edge' })], { now: NOW });
  assert.equal(fresh.usual, false);
  assert.deepEqual(fresh.watch.map(w => w.key), DEFAULT_WATCH);
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
