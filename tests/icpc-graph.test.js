// Run with:  node tests/icpc-graph.test.js
// The ICPC graph's layout (newtab/icpc-graph.js): units as nodes on a circle, solves as blooms.
import assert from 'node:assert/strict';
import { graphLayout, depths, bloomRadius } from '../extension/newtab/icpc-graph.js';
import { UNITS, ICPC_TOPICS, curriculumState, unitStatus } from '../extension/lib/curriculum.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const NOW = Date.UTC(2026, 10, 11);
// some made-up progress: implementation done, sorting under way
const cf = (slug, rating, tags, t) => ({ slug, site: 'codeforces', rating, cfTags: tags, t, title: slug, url: `https://x/${slug}` });
const solves = [];
for (let i = 0; i < 7; i++) solves.push(cf(`i${i}`, 1000 + i * 30, ['implementation'], NOW - (10 - i) * 864e5));
solves.push(cf('s1', 1100, ['sortings'], NOW - 3600e3), cf('s2', 1150, ['sortings'], NOW - 2 * 864e5));
const state = curriculumState(solves);
const byKey = Object.fromEntries(state.units.map(u => [u.key, u]));
const statusOf = (u) => unitStatus(u, byKey, state.current);
const L = graphLayout(state.units, ICPC_TOPICS, statusOf, { width: 1200, height: 800, now: NOW });
const node = (k) => L.nodes.find(n => n.key === k);
const dist = (n) => Math.hypot((n.x - L.cx) / L.rx, (n.y - L.cy) / L.ry);   // as a fraction of the oval

test('every unit is a node; every topic an arc, sized by its units, around the whole circle', () => {
  assert.equal(L.nodes.length, UNITS.length);
  assert.equal(L.sectors.length, ICPC_TOPICS.length);
  const total = L.sectors.reduce((s, x) => s + x.span, 0);
  assert.ok(total > 5.6 && total < 2 * Math.PI, `arcs cover ${total.toFixed(2)} rad`);
  assert.equal(L.sectors.reduce((s, x) => s + x.total, 0), UNITS.length);
});

test('it fills the page: an oval as wide as the canvas allows, not a circle in the middle', () => {
  assert.ok(L.rx > L.ry * 1.2, `rx ${L.rx} vs ry ${L.ry}`);
  const xs = L.nodes.map(n => n.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 1200 * 0.7, 'units spread across most of the width');
});

test('basics inside, the hardest outside: the ring a unit sits on is its depth', () => {
  const d = depths(UNITS);
  assert.ok(dist(node('impl')) < dist(node('sorting')) && dist(node('sorting')) < dist(node('bsearch')));
  const avg = (k) => { const ns = L.nodes.filter(n => d[n.key] === k); return ns.reduce((s, n) => s + dist(n), 0) / ns.length; };
  for (let k = 1; k <= 5; k++) assert.ok(avg(k) > avg(k - 1), `depth ${k} further out than ${k - 1}`);
  for (const n of L.nodes) assert.ok(dist(n) > L.r0 * 0.9 && dist(n) < 1.08, `${n.key} inside the oval, outside the middle`);
});

test('solves branch out from their unit: one dot each, linked back, fanning away from the middle', () => {
  const impl = node('impl'), sorting = node('sorting');
  assert.equal(impl.dots.length, 7);
  assert.equal(sorting.dots.length, 2);
  for (const dt of impl.dots) assert.ok(Math.hypot(dt.x - impl.x, dt.y - impl.y) <= bloomRadius(7, L.k) + 0.01);
  assert.ok(bloomRadius(30) > bloomRadius(7) && bloomRadius(0) === 0);
  // each solve links back to the unit or a solve already placed
  const placedPts = [[impl.x, impl.y]];
  for (const dt of impl.dots) {
    assert.ok(placedPts.some(([x, y]) => Math.abs(x - dt.px) < 1e-9 && Math.abs(y - dt.py) < 1e-9), 'links to something already there');
    placedPts.push([dt.x, dt.y]);
  }
  // the fan points away from the middle
  const out = Math.atan2(impl.y - L.cy, impl.x - L.cx);
  for (const dt of impl.dots) {
    let d = Math.atan2(dt.y - impl.y, dt.x - impl.x) - out;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    assert.ok(Math.abs(d) < 1.15 + 0.25, `a dot ${d.toFixed(2)} rad off the outward direction`);
  }
  assert.equal(sorting.dots.find(d => d.slug === 's1').tone, 'today');
  assert.equal(impl.dots[0].tone, 'mid', 'older solves are dimmer');
});

test('the web: a problem using two techniques is one dot, linked to the other unit', () => {
  const both = [...solves, cf('g1', 1500, ['dp', 'graphs'], NOW - 864e5)];
  const st = curriculumState(both);
  const by = Object.fromEntries(st.units.map(u => [u.key, u]));
  const G = graphLayout(st.units, ICPC_TOPICS, (u) => unitStatus(u, by, st.current), { width: 1200, height: 800, now: NOW });
  const holders = G.nodes.filter(n => n.dots.some(d => d.slug === 'g1'));
  assert.equal(holders.length, 1, 'drawn once');
  const users = st.units.filter(u => u.solved.some(x => x.slug === 'g1')).map(u => u.key);
  assert.ok(users.length >= 2, `counts toward ${users.join(', ')}`);
  const links = G.web.filter(w => w.dot.slug === 'g1');
  assert.equal(links.length, users.length - 1, 'one link to each other unit it counts toward');
  assert.ok(links.every(w => w.from === holders[0] && users.includes(w.to.key)));
});

test('status and links: done, now, fog ahead; links only into units you can see', () => {
  assert.equal(node('impl').status, 'done');
  assert.ok(['now', 'open'].includes(node('sorting').status));
  assert.equal(node('dsadv').status, 'locked');
  assert.ok(L.links.some(l => l.a.key === 'impl' && l.b.key === 'sorting'));
  assert.ok(!L.links.some(l => l.b.status === 'locked'), 'no links into the fog');
  assert.ok(L.links.filter(l => l.b.status === 'next').every(l => l.faint));
});

test('blooms do not overlap much, and the layout is the same every time', () => {
  const again = graphLayout(state.units, ICPC_TOPICS, statusOf, { width: 1200, height: 800, now: NOW });
  assert.deepEqual(again.nodes.map(n => [Math.round(n.x), Math.round(n.y)]), L.nodes.map(n => [Math.round(n.x), Math.round(n.y)]));
  let worst = Infinity;
  for (let i = 0; i < L.nodes.length; i++) for (let j = i + 1; j < L.nodes.length; j++) {
    const p = L.nodes[i], q = L.nodes[j];
    worst = Math.min(worst, Math.hypot(p.x - q.x, p.y - q.y) - Math.max(p.bloom, 4) - Math.max(q.bloom, 4));
  }
  assert.ok(worst > -2, `closest blooms overlap by ${(-worst).toFixed(1)}px`);
});

test('fast: laying out a full graph with hundreds of solves takes a few milliseconds', () => {
  const many = state.units.map(u => ({ ...u, solved: Array.from({ length: 12 }, (_, i) => ({ slug: `${u.key}-${i}`, t: NOW })) }));
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) graphLayout(many, ICPC_TOPICS, () => 'done', { width: 1200, height: 800, now: NOW });
  const ms = (performance.now() - t0) / 10;
  assert.ok(ms < 25, `${ms.toFixed(1)}ms per layout`);
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
