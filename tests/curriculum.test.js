// Run with:  node tests/curriculum.test.js
// The ICPC curriculum: units that open as the ones they build on are done, and the daily set.
import assert from 'node:assert/strict';
import { UNITS, UNIT_BY_KEY, ICPC_TOPICS, inUnit, curriculumState, pickDaily, lcRating, icpcTopicOf, unitOf, NEED } from '../extension/lib/curriculum.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const cf = (slug, rating, tags, extra = {}) => ({ slug, site: 'codeforces', rating, cfTags: tags, ...extra });
const lc = (slug, difficulty, acRate, tags) => ({ slug, site: 'leetcode', rating: lcRating({ difficulty, acRate }), lcTags: tags, difficulty });

test('every unit builds only on units before it, and every topic it names exists', () => {
  const seen = new Set();
  for (const u of UNITS) {
    for (const a of u.after) assert.ok(seen.has(a), `${u.key} builds on ${a}, which comes later`);
    seen.add(u.key);
    assert.ok(u.band[0] < u.band[1]);
  }
});

test('a problem is in a unit by its tags and rating band (either site)', () => {
  const impl = UNIT_BY_KEY.impl, dp1 = UNIT_BY_KEY.dp1;
  assert.ok(inUnit(impl, cf('a', 900, ['implementation'])));
  assert.ok(!inUnit(impl, cf('b', 1900, ['implementation'])), 'far above the band');
  assert.ok(inUnit(dp1, lc('c', 'Medium', 45, ['dynamic-programming'])));
  assert.ok(!inUnit(dp1, lc('d', 'Medium', 45, ['tree'])));
  assert.equal(lcRating({ difficulty: 'Medium', acRate: 50 }), 1400);
});

test('a unit is done after NEED clean solves with two in its upper half; what builds on it opens', () => {
  let solves = [];
  for (let i = 0; i < NEED; i++) solves.push({ ...cf(`i${i}`, 900, ['implementation']), t: i });
  let s = curriculumState(solves);
  const u = (k) => s.units.find(x => x.key === k);
  assert.equal(u('impl').n, NEED);
  assert.equal(u('impl').done, false, 'all at the easy end');
  solves = solves.concat([{ ...cf('h1', 1100, ['implementation']), t: 9 }, { ...cf('h2', 1150, ['brute force']), t: 10 }]);
  s = curriculumState(solves);
  assert.equal(u('impl').done, true);
  assert.ok(u('sorting').open && u('prefix').open && u('bfsdfs').open);
  assert.ok(!u('bsearch').open, 'needs sorting and prefix done first');
  assert.deepEqual(s.current, ['sorting', 'prefix']);
});

test('nothing solved: the root is open and current', () => {
  const s = curriculumState([]);
  assert.deepEqual(s.current, ['impl']);
  assert.equal(s.units.filter(u => u.open).length, 1);
});

test('daily set: learn, a stretch and a review, aimed at their chances; n sets the size', () => {
  const state = curriculumState([]);
  const pool = [];
  for (let r = 800; r <= 1400; r += 50) pool.push(cf(`p${r}`, r, ['implementation'], { title: `P${r}` }));
  const pOf = (p) => 1 / (1 + 10 ** ((p.rating - 1000) / 400));     // someone rated 1000
  const review = { slug: 'two-sum', site: 'leetcode', title: 'Two Sum', area: 'arrays & hashing · hashing & counting' };
  const set = pickDaily({ state, pool, pOf, review, n: 4, rng: () => 0 });
  assert.deepEqual(set.map(x => x.slot), ['learn', 'learn', 'stretch', 'review']);
  assert.equal(set[3].slug, 'two-sum');
  const learn = set.filter(x => x.slot === 'learn');
  for (const x of learn) assert.ok(Math.abs(x.p - 0.65) < 0.08, `learn at ${x.p}`);
  assert.ok(set[2].rating >= 1000 && set[2].p < 0.55, `stretch ${set[2].rating} at ${set[2].p}`);
  assert.equal(new Set(set.map(x => x.slug)).size, 4, 'no repeats');
  assert.deepEqual(pickDaily({ state, pool, pOf, review, n: 2, rng: () => 0 }).map(x => x.slot), ['learn', 'learn']);
  assert.equal(pickDaily({ state, pool, pOf, review, n: 7, rng: () => 0 }).length, 7);
});

test('dots go in an arc by their tags; every unit topic is an arc', () => {
  const topics = new Set(ICPC_TOPICS.map(t => t.key));
  for (const u of UNITS) assert.ok(topics.has(u.topic), u.key);
  assert.equal(icpcTopicOf(lc('a', 'Medium', 50, ['array', 'binary-tree', 'depth-first-search'])), 'trees');
  assert.equal(icpcTopicOf(lc('b', 'Easy', 70, ['array', 'string'])), 'basics', 'plain strings are implementation');
  assert.equal(icpcTopicOf(cf('c', 1500, ['dp', 'greedy'])), 'dp');
  assert.equal(unitOf(cf('d', 1950, ['dp']))?.key, 'dp2', 'the band centred nearest');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
