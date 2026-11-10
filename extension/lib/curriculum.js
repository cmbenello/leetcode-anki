// The ICPC curriculum: units of technique in an order that builds, and the
// daily set that walks you through them.
//
// A unit is a technique at a difficulty band, with the units it builds on
// ("after"). It's a tree (a DAG): basics at the root, and every unit opens
// once the units it needs are done, so the curriculum grows outward as you
// go. Problems come from both sites:
//   * Codeforces: problems carrying one of the unit's tags, rated within its
//     band (a little above is fine: stretch work counts);
//   * LeetCode: problems with one of its LeetCode tags, placed on the same
//     scale by lcRating() (LeetCode has nothing for some units, e.g. flows).
// A unit is done after NEED clean solves in its band (cleanScore ≥ 0.65,
// lib/strength.js), at least TOP_NEED of them in the upper half: volume
// alone at the easy end doesn't finish it. Only solves from the curriculum's
// start day count (background.js icpcSince): it assumes you start from
// scratch, so you begin at the root.
//
// The daily set (pickDaily) is `n` problems:
//   * learn (about half): your current units, aimed at a ~65% chance;
//   * stretch (one, from 4 up): the upper half of a current unit, ~40%;
//   * review (one, from 3 up): the sister for your biggest Due-now area
//     (lib/sisters.js), else a done unit you haven't touched in a while.
// Pure: tested in tests/curriculum.test.js.

export const NEED = 5;
export const TOP_NEED = 2;
export const BAND_SLACK = { below: 100, above: 300 };
export const LEARN_P = 0.65;
export const STRETCH_P = 0.4;
export const REVIEW_P = 0.7;

// The topics units belong to (a unit's dot on the skill tree takes its hue).
export const ICPC_TOPICS = [
  { key: 'basics',   label: 'implementation', hue: 210 },
  { key: 'greedy',   label: 'greedy & constructive', hue: 30 },
  { key: 'search',   label: 'search & two pointers', hue: 145 },
  { key: 'strings',  label: 'strings', hue: 300 },
  { key: 'ds',       label: 'data structures', hue: 330 },
  { key: 'geometry', label: 'geometry', hue: 50 },
  { key: 'math',     label: 'math', hue: 265 },
  { key: 'dp',       label: 'dynamic programming', hue: 165 },
  { key: 'trees',    label: 'trees', hue: 120 },
  { key: 'graphs',   label: 'graphs', hue: 200 },
];

const U = (key, label, topic, band, cf, lc, after = []) => ({ key, label, short: SHORT[key] || label, topic, band, cf, lc, after });
// shorter names for the skill tree
const SHORT = {
  impl: 'implementation', sorting: 'sorting & greedy', prefix: 'prefix sums', numtheory: 'number theory',
  bits: 'bits & brute force', bsearch: 'binary search', bfsdfs: 'BFS & DFS', dp1: 'DP basics', constructive: 'constructive',
  trees: 'trees', dsu: 'DSU & MST', shortest: 'shortest paths', combin: 'combinatorics', strings: 'hashing & KMP',
  games: 'games', dp2: 'DP: knapsack, bitmask', rangeq: 'range queries', geometry: 'geometry', treedp: 'LCA & tree DP',
  dsadv: 'advanced DS', flows: 'flows & matching', suffix: 'suffix structures', dnc: 'D&C, FFT',
};

export const UNITS = [
  U('impl', 'implementation', 'basics', [800, 1200], ['implementation', 'brute force'], ['simulation', 'enumeration']),
  U('sorting', 'sorting & greedy', 'greedy', [1000, 1400], ['greedy', 'sortings'], ['greedy', 'sorting'], ['impl']),
  U('prefix', 'prefix sums & two pointers', 'search', [1100, 1500], ['two pointers'], ['prefix-sum', 'two-pointers', 'sliding-window'], ['impl']),
  U('numtheory', 'number theory', 'math', [1200, 1700], ['number theory'], ['number-theory'], ['impl']),
  U('bits', 'bits & brute force', 'basics', [1200, 1600], ['bitmasks', 'brute force'], ['bit-manipulation', 'bitmask', 'enumeration'], ['impl']),
  U('bsearch', 'binary search', 'search', [1200, 1600], ['binary search'], ['binary-search'], ['sorting', 'prefix']),
  U('bfsdfs', 'BFS & DFS', 'graphs', [1300, 1700], ['dfs and similar', 'graphs'], ['breadth-first-search', 'depth-first-search', 'graph'], ['impl']),
  U('dp1', 'DP basics', 'dp', [1300, 1700], ['dp'], ['dynamic-programming', 'memoization'], ['prefix']),
  U('constructive', 'constructive', 'greedy', [1300, 1800], ['constructive algorithms'], [], ['sorting']),
  U('trees', 'trees', 'trees', [1400, 1800], ['trees'], ['tree', 'binary-tree'], ['bfsdfs']),
  U('dsu', 'DSU & spanning trees', 'graphs', [1500, 1900], ['dsu'], ['union-find', 'minimum-spanning-tree'], ['bfsdfs']),
  U('shortest', 'shortest paths', 'graphs', [1600, 2000], ['shortest paths'], ['shortest-path'], ['bfsdfs']),
  U('combin', 'combinatorics & probability', 'math', [1600, 2000], ['combinatorics', 'probabilities'], ['combinatorics', 'probability-and-statistics'], ['numtheory']),
  U('strings', 'hashing, KMP & Z', 'strings', [1600, 2100], ['strings', 'hashing'], ['string-matching', 'rolling-hash', 'hash-function'], ['prefix']),
  U('games', 'games', 'math', [1600, 2100], ['games'], ['game-theory'], ['dp1']),
  U('dp2', 'DP: knapsack, bitmask, intervals', 'dp', [1700, 2100], ['dp'], ['bitmask', 'knapsack-problem', 'dynamic-programming'], ['dp1', 'bits']),
  U('rangeq', 'range queries (BIT, segment tree)', 'ds', [1700, 2100], ['data structures'], ['segment-tree', 'binary-indexed-tree'], ['bsearch', 'prefix']),
  U('geometry', 'geometry', 'geometry', [1800, 2300], ['geometry'], ['geometry'], ['numtheory']),
  U('treedp', 'LCA, lifting & tree DP', 'trees', [1900, 2300], ['trees'], ['lowest-common-ancestor', 'binary-lifting', 'dp-on-trees'], ['trees', 'dp1']),
  U('dsadv', 'advanced data structures', 'ds', [2000, 2400], ['data structures'], ['segment-tree', 'ordered-set'], ['rangeq']),
  U('flows', 'flows & matching', 'graphs', [2000, 2500], ['flows', 'graph matchings'], [], ['shortest']),
  U('suffix', 'suffix structures', 'strings', [2100, 2600], ['string suffix structures'], ['suffix-array'], ['strings']),
  U('dnc', 'divide & conquer, FFT', 'math', [2100, 2600], ['divide and conquer', 'fft', 'meet-in-the-middle'], ['divide-and-conquer'], ['combin', 'dp2']),
];
export const UNIT_BY_KEY = Object.fromEntries(UNITS.map(u => [u.key, u]));

const LC_BASE = { Easy: 950, Medium: 1400, Hard: 1900 };
/** A LeetCode problem on the Codeforces scale: its label, nudged by acceptance. Rough on purpose. */
export function lcRating(item) {
  const base = LC_BASE[item?.difficulty];
  if (base == null) return null;
  const a = Math.min(0.9, Math.max(0.1, (item.acRate ?? 50) / 100));
  return Math.round(base + 200 * Math.log10((1 - a) / a));
}

/**
 * A problem in the curriculum's terms: { slug, site, rating, cfTags?, lcTags? }.
 * Does it belong to the unit? Right kind of problem, rated around its band.
 */
export function inUnit(unit, p) {
  if (p.rating == null) return false;
  if (p.rating < unit.band[0] - BAND_SLACK.below || p.rating > unit.band[1] + BAND_SLACK.above) return false;
  if (p.site === 'codeforces') return (p.cfTags || []).some(t => unit.cf.includes(t));
  return (p.lcTags || []).some(t => unit.lc.includes(t));
}

const mid = (u) => (u.band[0] + u.band[1]) / 2;

/**
 * The skill tree's shape, read left to right. A unit hangs off the
 * prerequisite it builds on most directly (its deepest one; the first listed
 * on a tie), so the picture is a tree; its other prerequisites are kept in
 * `also` (shown on hover). Column = depth. A parent sits on its first child's
 * row, and the child with the longest chain below it goes first, so the
 * main lines run straight across.
 * → { nodes: [{ key, col, row, parent, also }], rows, cols }
 */
export function skillTree(units = UNITS) {
  const byKey = Object.fromEntries(units.map(u => [u.key, u]));
  const depth = {};
  const d = (u) => (depth[u.key] ??= u.after.length ? 1 + Math.max(...u.after.map(k => d(byKey[k]))) : 0);
  units.forEach(d);
  const parent = {}, kids = {};
  for (const u of units) {
    if (!u.after.length) continue;
    const p = u.after.reduce((best, k) => (depth[k] > depth[best] ? k : best), u.after[0]);
    parent[u.key] = p;
    (kids[p] ??= []).push(u.key);
  }
  const height = {};
  const h = (k) => (height[k] ??= (kids[k] || []).length ? 1 + Math.max(...kids[k].map(h)) : 0);
  const rowOf = {};
  let rows = 0;
  const place = (k) => {
    const ch = [...(kids[k] || [])].sort((a, b) => h(b) - h(a));
    if (!ch.length) { rowOf[k] = rows++; return; }
    ch.forEach(place);
    rowOf[k] = rowOf[ch[0]];
  };
  for (const u of units) if (!u.after.length) place(u.key);
  return {
    nodes: units.map(u => ({ key: u.key, col: depth[u.key], row: rowOf[u.key], parent: parent[u.key] ?? null,
                             also: u.after.filter(k => k !== parent[u.key]) })),
    rows, cols: 1 + Math.max(...Object.values(depth)),
  };
}

/** done · now (one of the two you're on) · open · next (opens once what it needs is open) · locked */
export function unitStatus(u, byKey, current = []) {
  if (u.done) return 'done';
  if (u.open) return current.includes(u.key) ? 'now' : 'open';
  return u.after.every(k => byKey[k]?.done || byKey[k]?.open) ? 'next' : 'locked';
}


/**
 * Where you are in the curriculum.
 * solves: clean solves [{ slug, site, rating, cfTags/lcTags, t }]
 * → { units: [{ ...unit, n, top, done, open, last }], current: [unit keys] }
 *   n: clean solves in band, top: of those in its upper half, done, open
 *   (everything it builds on is done), last: when you last solved one.
 */
export function curriculumState(solves, { drills = [], need = {}, focus = null } = {}) {
  // drills: the coach's extra branches (lib/coach.js), units of their own that
  // hang off a unit and don't gate anything; need: per-unit solve targets the
  // coach raised or lowered; focus: the units it says to work on now
  const all = [...UNITS, ...drills];
  const out = {};
  for (const u of all) {
    const seen = new Map();
    for (const s of solves) {
      if (s.rating < u.band[0] || !inUnit(u, s) || (u.since && s.t < u.since)) continue;
      const prev = seen.get(s.slug);
      if (!prev || s.t > prev.t) seen.set(s.slug, s);
    }
    const list = [...seen.values()];
    const top = list.filter(s => s.rating >= mid(u)).length;
    const target = need[u.key] ?? u.need ?? NEED;
    const topNeed = u.drill ? 0 : Math.min(TOP_NEED, target);
    out[u.key] = { ...u, n: list.length, top, need: target, done: list.length >= target && top >= topNeed,
                   last: list.reduce((m, s) => Math.max(m, s.t), 0) || null };
  }
  for (const u of UNITS) out[u.key].open = u.after.every(k => out[k].done);
  for (const d of drills) out[d.key].open = true;          // the coach opened it
  const units = all.map(u => out[u.key]);
  // current: the coach's focus when it names open units; otherwise two open
  // units, one to finish (the furthest along) and one new ground (the
  // earliest in curriculum order). Only finishing would never start a unit
  // LeetCode can't help with (constructive); only order would leave a
  // nearly-done unit hanging.
  const open = units.filter(u => u.open && !u.done);
  const current = (focus || []).filter(k => out[k]?.open && !out[k].done).slice(0, 2);
  if (!current.length) {
    const core = open.filter(u => !u.drill);
    const furthest = core.filter(u => u.n + u.top > 0).sort((a, b) => (b.n + b.top) - (a.n + a.top))[0];
    if (furthest) current.push(furthest.key);
    for (const u of core) { if (current.length >= 2) break; if (!current.includes(u.key)) current.push(u.key); }
  }
  return { units, current };
}

/**
 * Today's problems.
 * state:      curriculumState(...)
 * pool:       candidate problems you haven't tried [{ slug, site, rating, cfTags/lcTags, title, ... }]
 * pOf(p):     predicted chance you solve it
 * review:     the sister for your biggest Due-now area, or null ({ slug, ... })
 * n:          how many (2–8)
 * rng():      [0,1) for tie-breaks, seeded per day so the set is stable
 * → [{ slot: 'learn'|'stretch'|'review', unit, p, ...problem }]
 */
export function pickDaily({ state, pool, pOf, review = null, n = 4, rng = Math.random }) {
  n = Math.max(2, Math.min(8, n | 0));
  const slots = [];
  const wantReview = n >= 3;
  const wantStretch = n >= 4 ? 1 : 0;
  const used = new Set();
  const take = (p, slot, unit) => { used.add(p.slug); slots.push({ ...p, slot, unit: unit?.key ?? null, p: p.p }); };

  const current = state.current.map(k => state.units.find(u => u.key === k));
  const best = (units, target, filter = () => true) => {
    let b = null;
    for (const u of units) {
      for (const p of pool) {
        if (used.has(p.slug) || !inUnit(u, p) || !filter(p, u)) continue;
        const prob = pOf(p);
        // Codeforces problems many people solved are the classics; a nudge for those
        const score = -Math.abs(prob - target) + (p.site === 'codeforces' ? Math.min(0.05, Math.log10(1 + (p.solved || 0)) / 100) : 0) + rng() * 0.01;
        if (!b || score > b.score) b = { p: { ...p, p: prob }, u, score };
      }
    }
    return b;
  };

  if (wantReview) {
    if (review) take({ ...review }, 'review', null);
    else {
      // keep a finished unit warm: the one you've gone longest without
      const stale = state.units.filter(u => u.done).sort((a, b) => (a.last ?? 0) - (b.last ?? 0))[0];
      const r = stale && best([stale], REVIEW_P);
      if (r) take(r.p, 'review', r.u);
    }
  }
  if (wantStretch && current.length) {
    const r = best(current, STRETCH_P, (p, u) => p.rating >= mid(u));
    if (r) take(r.p, 'stretch', r.u);
  }
  // learn: alternate between the current units
  let i = 0, misses = 0;
  while (slots.length < n && current.length && misses < current.length) {
    const u = current[i++ % current.length];
    const r = best([u], LEARN_P);
    if (r) { take(r.p, 'learn', r.u); misses = 0; } else misses++;
  }
  // order: learn first, then stretch, then review
  const order = { learn: 0, stretch: 1, review: 2 };
  return slots.sort((a, b) => order[a.slot] - order[b.slot]);
}
