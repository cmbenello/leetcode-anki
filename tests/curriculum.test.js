// Run with:  node tests/curriculum.test.js
// The ICPC curriculum: units that open as the ones they build on are done, and the daily set.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNITS, UNIT_BY_KEY, ICPC_TOPICS, inUnit, curriculumState, pickDaily, lcRating, skillTree, unitStatus, NEED, TOP_NEED, LC_UNITS, LC_SKIP, unitsFor } from '../extension/lib/curriculum.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const cf = (slug, rating, tags, extra = {}) => ({ slug, site: 'codeforces', rating, cfTags: tags, ...extra });
const lc = (slug, difficulty, acRate, tags) => ({ slug, site: 'leetcode', rating: lcRating({ difficulty, acRate }), lcTags: tags, difficulty });

test('LeetCode only: the units LeetCode can fill (checked against the bundled catalog), still in order', () => {
  const D = { E: 'Easy', M: 'Medium', H: 'Hard' };
  const cat = JSON.parse(readFileSync(new URL('../extension/data/catalog.json', import.meta.url), 'utf8'));
  const ps = cat.rows.filter(r => !r.p).map(r => ({ slug: r.s, site: 'leetcode', lcTags: r.g || [], rating: lcRating({ difficulty: D[r.d], acRate: r.a }) }));
  const enough = (u) => {
    const inb = ps.filter(p => p.rating >= u.band[0] && inUnit(u, p));
    return inb.length >= NEED && inb.filter(p => p.rating >= (u.band[0] + u.band[1]) / 2).length >= TOP_NEED;
  };
  for (const u of LC_UNITS) assert.ok(enough(u), `${u.key} has too few LeetCode problems: add it to LC_SKIP`);
  for (const k of LC_SKIP) assert.ok(!enough(UNIT_BY_KEY[k]), `${k} has enough LeetCode problems now: take it out of LC_SKIP`);
  assert.equal(LC_UNITS.length + LC_SKIP.length, UNITS.length);
  const seen = new Set();
  for (const u of LC_UNITS) { for (const a of u.after) assert.ok(seen.has(a), `${u.key} builds on ${a}`); seen.add(u.key); }
  assert.equal(unitsFor({ codeforces: false }), LC_UNITS);
  assert.equal(unitsFor({ codeforces: true }), UNITS);
  const s = curriculumState([], { units: LC_UNITS });
  assert.equal(s.units.length, LC_UNITS.length);
  assert.ok(!s.units.some(u => u.key === 'fft'));
  assert.deepEqual(s.current, ['impl'], 'starts at the root');
});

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
  assert.equal(lcRating({ difficulty: 'Medium', acRate: 50 }), 1550, 'a middling Medium: the middle of its range');
  assert.equal(lcRating({ difficulty: 'Easy', acRate: 95 }), 800, 'the easiest Easy');
  assert.equal(lcRating({ difficulty: 'Hard', acRate: 8 }), 2600, 'the hardest Hards reach the top units');
  assert.equal(lcRating({ difficulty: 'Medium', acRate: 10 }), 1900);
});

test('a unit is done after NEED clean solves with two in its upper half; what builds on it opens', () => {
  let solves = [];
  for (let i = 0; i < NEED; i++) solves.push({ ...cf(`i${i}`, 900, ['implementation']), t: i });
  let s = curriculumState(solves);
  const u = (k) => s.units.find(x => x.key === k);
  assert.equal(u('impl').n, NEED);
  assert.equal(u('impl').done, false, 'all at the easy end');
  solves = solves.concat([{ ...cf('h1', 1100, ['implementation']), t: 9 }, { ...cf('h2', 1150, ['implementation']), t: 10 }]);
  s = curriculumState(solves);
  assert.equal(u('impl').done, true);
  assert.ok(u('sorting').open && u('prefix').open && u('bfsdfs').open && u('complete').open);
  assert.ok(!u('bsearch').open, 'needs sorting done first');
  assert.ok(!u('dp1').open, 'needs prefix sums and complete search');
  assert.deepEqual(s.current, ['complete', 'sorting'], 'earliest open units in curriculum order');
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

test('skill tree: a tree read left to right, every unit placed once, each next to what it builds on', () => {
  const topics = new Set(ICPC_TOPICS.map(t => t.key));
  for (const u of UNITS) assert.ok(topics.has(u.topic), u.key);
  const t = skillTree();
  const at = Object.fromEntries(t.nodes.map(n => [n.key, n]));
  assert.equal(t.nodes.length, UNITS.length);
  assert.equal(new Set(t.nodes.map(n => `${n.col}:${n.row}`)).size, UNITS.length, 'no two units in one spot');
  for (const n of t.nodes) {
    if (!n.parent) { assert.equal(n.key, 'impl'); continue; }
    assert.equal(at[n.parent].col, n.col - 1, `${n.key} sits one column right of ${n.parent}`);
    assert.ok(at[n.parent].row <= n.row, `${n.key} is level with or below ${n.parent}`);
    assert.deepEqual([n.parent, ...n.also].sort(), [...UNIT_BY_KEY[n.key].after].sort());
  }
  assert.equal(at.treeadv.parent, 'segtree', 'hangs off its deepest prerequisite');
  assert.deepEqual(at.treeadv.also, ['lca']);
  assert.deepEqual(['impl', 'sorting', 'bsearch', 'fenwick', 'segtree', 'lazy', 'dsadv'].map(k => at[k].row), [0, 0, 0, 0, 0, 0, 0], 'the longest chain runs straight across');
});

test('the fuller syllabus: 50+ units, every topic covered, every unit has problems on some site', () => {
  assert.ok(UNITS.length >= 50, `${UNITS.length} units`);
  const topics = new Set(UNITS.map(u => u.topic));
  for (const t of ICPC_TOPICS) assert.ok(topics.has(t.key), `${t.key} has units`);
  for (const u of UNITS) assert.ok(u.cf.length || u.lc.length || u.cfAll, `${u.key} has a way to find problems`);
  assert.equal(new Set(UNITS.map(u => u.key)).size, UNITS.length, 'keys are unique');
});

test('a technique Codeforces has no tag for: all of its tags must be there (bitmask DP = bitmasks + dp)', () => {
  const dp2 = UNIT_BY_KEY.dp2;
  assert.ok(inUnit(dp2, cf('a', 2000, ['bitmasks', 'dp', 'greedy'])));
  assert.ok(!inUnit(dp2, cf('b', 2000, ['dp'])), 'plain DP is not bitmask DP');
  assert.ok(inUnit(dp2, lc('c', 'Hard', 40, ['bitmask', 'dynamic-programming'])));
});

test('unit status: done, now, open, next, locked', () => {
  const by = { a: { done: true }, b: { open: true }, c: {} };
  assert.equal(unitStatus({ key: 'x', done: true, after: [] }, by), 'done');
  assert.equal(unitStatus({ key: 'x', open: true, after: [] }, by, ['x']), 'now');
  assert.equal(unitStatus({ key: 'x', open: true, after: [] }, by), 'open');
  assert.equal(unitStatus({ key: 'x', after: ['a', 'b'] }, by), 'next');
  assert.equal(unitStatus({ key: 'x', after: ['c'] }, by), 'locked');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
