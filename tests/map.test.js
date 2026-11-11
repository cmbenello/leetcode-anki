// Run with:  node tests/map.test.js
// The ICPC map's layout (newtab/map.js): 53 units as hex regions of an oval.
import assert from 'node:assert/strict';
import { mapLayout, litCount, depths } from '../extension/newtab/map.js';
import { UNITS, ICPC_TOPICS } from '../extension/lib/curriculum.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const L = mapLayout(UNITS, ICPC_TOPICS, { width: 1100, height: 640 });
const region = (k) => L.regions.find(g => g.key === k);

test('every unit gets a region of its own, and every tile belongs to one', () => {
  assert.equal(L.regions.length, UNITS.length);
  assert.deepEqual(new Set(L.regions.map(g => g.key)), new Set(UNITS.map(u => u.key)));
  for (const t of L.tiles) assert.ok(t.region >= 0 && t.region < L.regions.length);
  assert.ok(L.tiles.length > 2000 && L.tiles.length < 3200, `${L.tiles.length} tiles`);
});

test('regions are about the same size: none tiny, none huge', () => {
  const sizes = L.regions.map(g => g.tiles.length).sort((a, b) => a - b);
  const mean = L.tiles.length / L.regions.length;
  assert.ok(sizes[0] > mean * 0.35, `smallest ${sizes[0]} vs mean ${mean.toFixed(0)}`);
  assert.ok(sizes.at(-1) < mean * 2.6, `largest ${sizes.at(-1)} vs mean ${mean.toFixed(0)}`);
});

test('each region is one piece (its tiles are connected)', () => {
  for (const g of L.regions) {
    const mine = new Set(g.tiles), seen = new Set([g.tiles[0]]), stack = [g.tiles[0]];
    while (stack.length) {
      const i = stack.pop();
      for (const j of L.neighbours(L.tiles[i])) if (j >= 0 && mine.has(j) && !seen.has(j)) { seen.add(j); stack.push(j); }
    }
    assert.ok(seen.size >= g.tiles.length * 0.97, `${g.key}: ${seen.size} of ${g.tiles.length} connected`);
  }
});

test('basics sit near the middle, the hardest units near the edge', () => {
  const d = depths(UNITS);
  const r = (k) => { const g = region(k); return Math.hypot((g.cx - L.cx) / L.rx, (g.cy - L.cy) / L.ry); };
  assert.ok(r('impl') < r('segtree') && r('segtree') < r('dsadv'), 'implementation, then segment tree, then advanced DS');
  const shallow = UNITS.filter(u => d[u.key] <= 1).map(u => r(u.key)), deep = UNITS.filter(u => d[u.key] >= 4).map(u => r(u.key));
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(avg(shallow) < avg(deep) - 0.2, `shallow ${avg(shallow).toFixed(2)} vs deep ${avg(deep).toFixed(2)}`);
});

test('a topic\'s units stay together (graphs units sit in one slice)', () => {
  const ang = (k) => { const g = region(k); return Math.atan2((g.cy - L.cy) / L.ry, (g.cx - L.cx) / L.rx); };
  const graphs = UNITS.filter(u => u.topic === 'graphs' && u.key !== 'bfsdfs').map(u => ang(u.key));
  const spread = Math.max(...graphs) - Math.min(...graphs);
  assert.ok(spread < 1.6 || spread > 2 * Math.PI - 1.6, `graphs spread over ${spread.toFixed(2)} rad`);
});

test('the tile under a point; lit tiles grow with solves, all when done, none in the fog', () => {
  const t = L.tiles[100];
  assert.equal(L.index(t.x + 1, t.y - 1), 100);
  assert.equal(L.index(L.cx, L.cy), -1, 'the middle is the hub, not a tile');
  const g = region('impl');
  assert.equal(litCount(g, { n: 0 }, 'open'), 0);
  assert.equal(litCount(g, { n: 2, need: 5 }, 'now'), Math.round(g.tiles.length * 0.4));
  assert.equal(litCount(g, { n: 9, need: 5 }, 'now'), g.tiles.length);
  assert.equal(litCount(g, { n: 0 }, 'done'), g.tiles.length);
  assert.equal(litCount(g, { n: 3 }, 'locked'), 0);
});

test('the same layout every time (nothing random), and it fits other sizes', () => {
  const again = mapLayout(UNITS, ICPC_TOPICS, { width: 1100, height: 640 });
  assert.deepEqual(again.regions.map(g => g.tiles.length), L.regions.map(g => g.tiles.length));
  const small = mapLayout(UNITS, ICPC_TOPICS, { width: 700, height: 460 });
  assert.equal(small.regions.length, UNITS.length);
  assert.ok(small.regions.every(g => g.tiles.length > 0));
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
