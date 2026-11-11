// Run with:  node tests/codeforces.test.js
// Codeforces catalog + submissions → the learner model's items and attempts.
import assert from 'node:assert/strict';
import { snapshotFromApi, parseSnapshot, cfConcepts, compactSubs, mergeSubs, cfAttempts, cfSolved, cfUrl, cfSlug, drillCfId }
  from '../extension/lib/codeforces.js';
import { priorBeta } from '../extension/lib/model.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// shaped like problemset.problems (made-up problems)
const API = {
  problems: [
    { contestId: 1000, index: 'A', name: 'Alpha', type: 'PROGRAMMING', rating: 800, tags: ['implementation', 'math'] },
    { contestId: 1000, index: 'B', name: 'Beta', type: 'PROGRAMMING', rating: 1600, tags: ['dp', 'constructive algorithms', '*special'] },
    { contestId: 1000, index: 'C', name: 'Unrated', type: 'PROGRAMMING', tags: ['greedy'] },
    { contestId: 1000, index: 'Q', name: 'Quiz', type: 'QUESTION', rating: 1000, tags: [] },
  ],
  problemStatistics: [{ contestId: 1000, index: 'A', solvedCount: 5000 }, { contestId: 1000, index: 'B', solvedCount: 900 }],
};
const sub = (id, sec, index, verdict, contestant = false) => ({ id, creationTimeSeconds: sec, verdict,
  problem: { contestId: 1000, index }, author: { participantType: contestant ? 'CONTESTANT' : 'PRACTICE' } });

test('the catalog keeps rated programming problems, with tags mapped onto LeetCode concepts', () => {
  const rows = parseSnapshot(snapshotFromApi(API, 1));
  assert.deepEqual(rows.map(r => r.slug), ['cf-1000-A', 'cf-1000-B']);
  assert.equal(rows[1].rating, 1600);
  assert.equal(rows[0].solved, 5000);
  assert.deepEqual(rows[1].tags, ['dp', 'constructive algorithms'], '"*special" dropped');
  assert.deepEqual(rows[1].concepts, ['dynamic-programming', 'cf:constructive-algorithms']);
  assert.deepEqual(cfConcepts(['dsu', 'shortest paths', 'flows']), ['union-find', 'shortest-path', 'cf:flows']);
});

test('one attempt per problem per sitting: wrong tries before OK are fails, compile errors and resubmits are not', () => {
  const subs = compactSubs([
    sub(1, 1000, 'A', 'WRONG_ANSWER'), sub(2, 1100, 'A', 'COMPILATION_ERROR'), sub(3, 1300, 'A', 'TIME_LIMIT_EXCEEDED'),
    sub(4, 1600, 'A', 'OK'), sub(5, 1700, 'A', 'OK'),                        // a resubmit after Accepted
    sub(6, 2000, 'B', 'WRONG_ANSWER', true),                                 // tried in a contest, never solved
    sub(7, 2000 + 5 * 3600, 'B', 'OK'),                                      // solved in a later sitting
  ]);
  const at = cfAttempts(subs, parseSnapshot(snapshotFromApi(API)).reduce((m, r) => ({ ...m, [r.slug]: r }), {}));
  assert.deepEqual(at.map(a => [a.slug, a.correct, a.fails, a.kind]),
    [['cf-1000-A', 1, 2, 'cf'], ['cf-1000-B', 0, 1, 'cf-contest'], ['cf-1000-B', 1, 0, 'cf']]);
  assert.equal(at[0].seconds, 600, 'first submission to Accepted');
  assert.deepEqual(at[0].tags, ['simulation', 'math']);
  assert.deepEqual(cfSolved(subs), { 'cf-1000-A': 1600e3, 'cf-1000-B': (2000 + 5 * 3600) * 1000 });
});

test('the rating card on Codeforces: felt difficulty and time-on-problem reach the model', () => {
  const subs = compactSubs([sub(1, 1000, 'A', 'WRONG_ANSWER'), sub(2, 1600, 'A', 'OK'), sub(3, 9000, 'B', 'OK')]);
  const bySlug = parseSnapshot(snapshotFromApi(API)).reduce((m, r) => ({ ...m, [r.slug]: r }), {});
  const at = cfAttempts(subs, bySlug, { 2: { slug: 'cf-1000-A', seconds: 1500, perceived: 4 } });
  assert.equal(at[0].perceived, 4);
  assert.equal(at[0].seconds, 1500, 'from opening the problem, not from the first submission');
  assert.ok(at[0].score < 1, 'a hard-felt solve is partial credit');
  assert.equal(at[1].perceived, null, 'not rated: full credit');
  assert.equal(at[1].score, 1);
});

test('merging submissions dedupes by id and keeps time order', () => {
  const a = compactSubs([sub(1, 10, 'A', 'OK'), sub(2, 20, 'B', 'OK')]);
  const b = compactSubs([sub(2, 20, 'B', 'OK'), sub(3, 5, 'A', 'WRONG_ANSWER')]);
  assert.deepEqual(mergeSubs(a, b).map(s => s.id), [3, 1, 2]);
});

test('ratings are the prior difficulty; urls and Drill ids', () => {
  assert.equal(priorBeta({ rating: 1900 }), 1900);
  assert.ok(Math.abs(priorBeta({ acRate: 50, difficulty: 'Medium' }) - 1200) < 1e-9, 'LeetCode prior unchanged');
  assert.equal(cfUrl(cfSlug(1462, 'D')), 'https://codeforces.com/problemset/problem/1462/D');
  assert.equal(cfUrl('cf-104114-A'), 'https://codeforces.com/gym/104114/problem/A');
  assert.equal(drillCfId('cf-1462-D'), 'cf:1462/D');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
