// Run with:  node tests/sisters.test.js
// Sister problems: a recent clean solve counts as reviewing the older problems it covers.
import assert from 'node:assert/strict';
import { solvesFrom, settleCoverage, covers, lastTouch, dueFamilies, COVER_AHEAD_MS } from '../extension/lib/sisters.js';
import { grade } from '../extension/lib/sm2.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const DAY = 864e5;
const NOW = Date.UTC(2026, 10, 10, 12);
// made-up problems: three BST problems (Easy, Medium, Hard), one plain tree DFS, one graph
const INFO = {
  'bst-easy': { family: 'trees/bst', rank: 0, similar: [] },
  'bst-med': { family: 'trees/bst', rank: 1, similar: [] },
  'bst-hard': { family: 'trees/bst', rank: 2, similar: [] },
  'tree-dfs': { family: 'trees/core', rank: 1, similar: ['bst-med'] },
  'graph-med': { family: 'graphs/core', rank: 1, similar: [] },
};
const infoOf = (s) => INFO[s] || null;
const gradeFn = (c, q, t) => grade(c, q, {}, t);
const card = (slug, lastT, dueT, extra = {}) => ({ slug, title: slug, intervalMin: 4320, reps: 2, ease: 1, lapses: 0, due: dueT,
  history: [{ t: lastT, q: 4 }], submissions: [{ t: lastT, status: 'Accepted' }], ...extra });
const solve = (slug, t, extra = {}) => ({ slug, ts: t, correct: 1, fails: 0, ...extra });

test('a clean Medium covers its due Easy and Medium sisters, never the Hard one, and adds no history', () => {
  const cards = [card('bst-easy', NOW - 60 * DAY, NOW - 50 * DAY), card('bst-hard', NOW - 60 * DAY, NOW - 50 * DAY),
                 card('graph-med', NOW - 60 * DAY, NOW - 50 * DAY)];
  const solves = solvesFrom([solve('bst-med', NOW - DAY)], infoOf);
  const out = settleCoverage(cards, solves, infoOf, gradeFn, NOW);
  assert.deepEqual(out.map(c => c.slug), ['bst-easy']);
  const c = out[0];
  assert.ok(c.due > NOW, 'no longer due');
  assert.equal(c.history.length, 1, 'history untouched: the model only learns from attempts on the problem itself');
  assert.deepEqual(c.coverage, [{ t: NOW - DAY, by: 'bst-med' }]);
  assert.equal(c.reps, 3);
});

test('LeetCode "Similar Questions" link families; the solve has to be clean', () => {
  const cards = [card('bst-med', NOW - 60 * DAY, NOW - 50 * DAY)];
  assert.equal(settleCoverage(cards, solvesFrom([solve('tree-dfs', NOW - DAY)], infoOf), infoOf, gradeFn, NOW).length, 1, 'similar list');
  const messy = [solve('tree-dfs', NOW - DAY, { fails: 3 }), solve('tree-dfs', NOW - DAY, { fails: 0, factorsPeeked: 1, correct: 0 }),
                 solve('tree-dfs', NOW - DAY, { perceived: 4 })];
  assert.equal(solvesFrom(messy, infoOf).length, 0, '3 wrong submits, a peek (not correct), a "very hard" feel');
  assert.equal(solvesFrom([solve('tree-dfs', NOW - DAY, { fails: 1, failedRuns: 2 })], infoOf).length, 1, 'a couple of misses is fine');
});

test('only solves after the old problem was last touched, and only when it is (nearly) due', () => {
  const recent = card('bst-easy', NOW - 2 * DAY, NOW + 10 * DAY);         // reviewed recently, not due for a while
  const old = card('bst-easy', NOW - 60 * DAY, NOW - 50 * DAY);
  const soon = card('bst-easy', NOW - 60 * DAY, NOW + COVER_AHEAD_MS / 2); // comes due tomorrow
  const before = solvesFrom([solve('bst-med', NOW - 70 * DAY)], infoOf);  // before you last touched it
  assert.equal(settleCoverage([recent], solvesFrom([solve('bst-med', NOW - DAY)], infoOf), infoOf, gradeFn, NOW).length, 0);
  assert.equal(settleCoverage([old], before, infoOf, gradeFn, NOW).length, 0);
  assert.equal(settleCoverage([soon], solvesFrom([solve('bst-med', NOW - 3600e3)], infoOf), infoOf, gradeFn, NOW).length, 1);
});

test('settling twice changes nothing more (a sister covers once); an old cover can leave it still due', () => {
  const cards = [card('bst-easy', NOW - 60 * DAY, NOW - 50 * DAY)];
  const solves = solvesFrom([solve('bst-med', NOW - 40 * DAY)], infoOf);
  const [c] = settleCoverage(cards, solves, infoOf, gradeFn, NOW);
  assert.ok(c.due < NOW, 'covered 40 days ago: due again by now, honestly');
  assert.equal(lastTouch(c), NOW - 40 * DAY);
  assert.equal(settleCoverage([c], solves, infoOf, gradeFn, NOW).length, 0, 'idempotent');
});

test('covers(): never itself, never a harder problem', () => {
  assert.equal(covers({ slug: 'a', family: 'f', rank: 1 }, { slug: 'a', family: 'f', rank: 0 }), false);
  assert.equal(covers({ slug: 'a', family: 'f', rank: 0 }, { slug: 'b', family: 'f', rank: 1 }), false);
  assert.equal(covers({ slug: 'a', family: 'f', rank: 2 }, { slug: 'b', family: 'f', rank: 1 }), true);
});

test('dueFamilies groups by family, biggest then most overdue first, with the hardest due rank', () => {
  const due = [card('bst-easy', 0, NOW - 5 * DAY), card('bst-hard', 0, NOW - 2 * DAY), card('graph-med', 0, NOW - 9 * DAY)];
  const fams = dueFamilies(due, infoOf);
  assert.deepEqual(fams.map(f => [f.family, f.cards.length, f.rank]), [['trees/bst', 2, 2], ['graphs/core', 1, 1]]);
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
