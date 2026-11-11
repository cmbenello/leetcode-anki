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
// Today's set: − / + go from 2 up to this (high enough that you won't run out)
export const DAILY_MAX = 30;

// The topics units belong to (a unit's dot on the skill tree takes its hue).
export const ICPC_TOPICS = [
  { key: 'basics',   label: 'implementation', hue: 210 },
  { key: 'greedy',   label: 'greedy', hue: 30 },
  { key: 'search',   label: 'search', hue: 145 },
  { key: 'strings',  label: 'strings', hue: 300 },
  { key: 'ds',       label: 'data structures', hue: 330 },
  { key: 'geometry', label: 'geometry', hue: 50 },
  { key: 'math',     label: 'math', hue: 265 },
  { key: 'dp',       label: 'DP', hue: 165 },
  { key: 'trees',    label: 'trees', hue: 120 },
  { key: 'graphs',   label: 'graphs', hue: 200 },
];

// U(key, short name for the tree, full name, topic, rating band, Codeforces
// tags (any), LeetCode tags (any), builds on, extra). extra.cfAll: tags a
// Codeforces problem must ALL have (bitmask DP = bitmasks + dp), for
// techniques Codeforces has no tag of their own for.
const U = (key, short, label, topic, band, cf, lc, after = [], extra = {}) => ({ key, short, label, topic, band, cf, lc, after, ...extra });

// 53 units, roughly the ICPC syllabus from the basics up to flows, FFT and
// advanced data structures. Each one has problems behind it on at least one
// site; a technique with no tag anywhere (Mo's algorithm, convex hull trick
// alone) is folded into the closest unit that has one. Every unit comes
// after the units it builds on (tests/curriculum.test.js checks).
export const UNITS = [
  // the basics
  U('impl', 'implementation', 'implementation', 'basics', [800, 1200], ['implementation'], ['simulation']),
  U('complete', 'complete search', 'complete search (brute force)', 'basics', [900, 1400], ['brute force'], ['enumeration', 'brute-force-search'], ['impl']),
  U('sorting', 'sorting', 'sorting', 'greedy', [900, 1300], ['sortings'], ['sorting', 'counting-sort'], ['impl']),
  U('modmath', 'math basics', 'math basics: gcd, modular arithmetic', 'math', [900, 1400], ['math'], ['math', 'greatest-common-divisor', 'euclidean-algorithm'], ['impl']),
  U('strbasics', 'strings', 'string processing', 'strings', [900, 1400], ['strings'], ['string'], ['impl']),
  U('stacks', 'stacks & queues', 'stacks, queues & monotonic stacks', 'ds', [1000, 1500], [], ['stack', 'queue', 'monotonic-stack', 'monotonic-queue', 'bracket-sequences'], ['impl']),
  U('prefix', 'prefix sums', 'prefix sums & difference arrays', 'search', [1100, 1500], [], ['prefix-sum'], ['impl']),
  U('bits', 'bit manipulation', 'bit manipulation', 'basics', [1100, 1600], ['bitmasks'], ['bit-manipulation'], ['impl']),
  U('bfsdfs', 'BFS & DFS', 'BFS & DFS, flood fill', 'graphs', [1200, 1600], ['dfs and similar', 'graphs'], ['breadth-first-search', 'depth-first-search', 'graph'], ['impl']),
  U('greedy', 'greedy', 'greedy', 'greedy', [1000, 1500], ['greedy'], ['greedy'], ['sorting']),
  U('recursion', 'backtracking', 'recursion & backtracking', 'basics', [1100, 1600], [], ['backtracking', 'recursion'], ['complete'], { cfAll: ['brute force', 'dfs and similar'] }),
  U('twoptr', 'two pointers', 'two pointers & sliding window', 'search', [1100, 1600], ['two pointers'], ['two-pointers', 'sliding-window'], ['sorting']),
  U('bsearch', 'binary search', 'binary search (and on the answer)', 'search', [1200, 1700], ['binary search'], ['binary-search'], ['sorting']),
  U('heaps', 'heaps & sets', 'heaps & ordered sets', 'ds', [1200, 1700], ['data structures'], ['heap-priority-queue', 'ordered-set'], ['sorting']),
  U('numtheory', 'primes & divisors', 'number theory: primes, divisors, sieves', 'math', [1200, 1700], ['number theory'], ['number-theory', 'prime-factorization', 'sieve-theory', 'primality-test', 'prime-number-sieve'], ['modmath']),
  U('constructive', 'constructive', 'constructive', 'greedy', [1300, 1800], ['constructive algorithms'], [], ['greedy']),
  // the core
  U('dp1', 'DP basics', 'dynamic programming basics', 'dp', [1300, 1700], ['dp'], ['dynamic-programming', 'memoization'], ['prefix', 'complete']),
  U('trees', 'trees', 'trees: traversal, diameter, subtrees', 'trees', [1300, 1800], ['trees'], ['tree', 'binary-tree'], ['bfsdfs']),
  U('topo', 'topological sort', 'topological sort & DAGs', 'graphs', [1400, 1900], [], ['topological-sort', 'directed-acyclic-graph'], ['bfsdfs'], { cfAll: ['graphs', 'dp'] }),
  U('shortest', 'shortest paths', 'shortest paths: Dijkstra, Bellman-Ford, Floyd', 'graphs', [1500, 2000], ['shortest paths'], ['shortest-path', 'dijkstra', '0-1-bfs', 'bellman-ford-algorithm', 'floyd-warshall-algorithm'], ['bfsdfs']),
  U('dsu', 'DSU', 'disjoint set union', 'graphs', [1500, 1900], ['dsu'], ['union-find'], ['bfsdfs']),
  U('knapsack', 'knapsack', 'knapsack & subset DP', 'dp', [1500, 1900], ['dp'], ['knapsack-problem', '0-1-knapsack', 'complete-knapsack'], ['dp1']),
  U('seqdp', 'LIS & LCS', 'sequence DP: LIS, LCS, edit distance', 'dp', [1500, 2000], ['dp'], ['longest-increasing-subsequence', 'longest-common-subsequence'], ['dp1']),
  U('trie', 'tries', 'tries & Aho-Corasick', 'strings', [1500, 2100], [], ['trie', 'aho-corasick-algorithm'], ['strbasics'], { cfAll: ['strings', 'data structures'] }),
  U('interactive', 'interactive', 'interactive problems', 'search', [1500, 2200], ['interactive'], ['interactive'], ['bsearch']),
  U('geometry', 'geometry', 'geometry basics: vectors, cross products', 'geometry', [1500, 2000], ['geometry'], ['geometry', 'polygons'], ['modmath']),
  U('bipartite', 'bipartite graphs', 'bipartite graphs & colouring', 'graphs', [1600, 2100], [], ['bipartite-graph', 'graph-coloring'], ['bfsdfs']),
  U('fenwick', 'Fenwick tree', 'Fenwick tree (BIT)', 'ds', [1600, 2000], [], ['binary-indexed-tree'], ['prefix', 'bsearch']),
  U('combin', 'combinatorics', 'combinatorics & modular inverses', 'math', [1600, 2100], ['combinatorics'], ['combinatorics', 'fermats-little-theorem', 'inclusion-exclusion-principle'], ['numtheory']),
  U('games', 'game theory', 'game theory: Nim, Sprague-Grundy', 'math', [1600, 2200], ['games'], ['game-theory', 'nim-game', 'sprague-grundy-theorem', 'minimax-algorithm', 'impartial-game'], ['dp1']),
  U('hashing', 'string hashing', 'string hashing', 'strings', [1600, 2100], ['hashing'], ['rolling-hash', 'hash-function'], ['strbasics', 'prefix']),
  U('mst', 'spanning trees', 'minimum spanning trees', 'graphs', [1700, 2100], [], ['minimum-spanning-tree', 'prims-algorithm', 'kruskals-algorithm'], ['dsu'], { cfAll: ['dsu', 'graphs'] }),
  U('treedp', 'tree DP', 'DP on trees', 'trees', [1700, 2200], [], ['dp-on-trees'], ['trees', 'dp1'], { cfAll: ['trees', 'dp'] }),
  U('kmp', 'KMP & Z', 'KMP, prefix function & Z-function', 'strings', [1700, 2200], ['strings'], ['string-matching', 'knuth-morris-pratt-algorithm', 'z-algorithm'], ['hashing']),
  // the harder core
  U('segtree', 'segment tree', 'segment trees', 'ds', [1800, 2200], ['data structures'], ['segment-tree'], ['fenwick']),
  U('dp2', 'bitmask DP', 'bitmask DP', 'dp', [1800, 2300], [], ['bitmask'], ['dp1', 'bits'], { cfAll: ['bitmasks', 'dp'] }),
  U('lca', 'LCA', 'LCA & binary lifting', 'trees', [1800, 2300], ['trees'], ['lowest-common-ancestor', 'binary-lifting'], ['trees']),
  U('probdp', 'expected value', 'probability & expected value', 'math', [1800, 2300], ['probabilities'], ['probability-and-statistics'], ['combin', 'dp1']),
  U('ternary', 'ternary search', 'ternary search', 'search', [1800, 2300], ['ternary search'], ['ternary-search'], ['bsearch']),
  U('meetmid', 'meet in the middle', 'meet in the middle', 'basics', [1800, 2400], ['meet-in-the-middle'], ['meet-in-the-middle'], ['complete', 'bits']),
  U('dnc', 'divide & conquer', 'divide & conquer', 'search', [1800, 2300], ['divide and conquer'], ['divide-and-conquer', 'merge-sort'], ['recursion', 'bsearch']),
  U('matrix', 'matrix power', 'matrix exponentiation & linear algebra', 'math', [1900, 2400], ['matrices'], ['linear-algebra'], ['combin']),
  U('scc', 'SCC & bridges', 'SCCs, 2-SAT, bridges & Euler paths', 'graphs', [2000, 2500], ['2-sat'], ['strongly-connected-component', 'tarjans-scc-algorithm', 'kosarajus-algorithm', 'biconnected-component', 'bridge-graph', 'articulation-point', 'eulerian-circuit', 'eulerian-path'], ['topo']),
  U('flows', 'flows & matching', 'max flow, min cut & matching', 'graphs', [2000, 2600], ['flows', 'graph matchings'], ['flow-network', 'matching-graph', 'minimum-cost-flow', 'maximum-flow'], ['shortest', 'bipartite']),
  U('crt', 'advanced number theory', 'CRT, extended Euclid, totient', 'math', [2000, 2600], ['chinese remainder theorem'], ['extended-euclidean-algorithm', 'eulers-totient-function', 'bezouts-lemma'], ['numtheory']),
  U('sqrt', 'sqrt decomposition', 'sqrt decomposition & offline queries', 'ds', [2000, 2500], [], ['sqrt-decomposition'], ['segtree'], { cfAll: ['data structures', 'brute force'] }),
  U('geo2', 'convex hull & sweep', 'convex hull & sweep line', 'geometry', [2000, 2600], ['geometry'], ['convex-hull', 'sweep-line', 'nearest-pair-of-points'], ['geometry']),
  U('lazy', 'lazy propagation', 'lazy propagation & segment tree tricks', 'ds', [2100, 2600], ['data structures'], ['segment-tree'], ['segtree']),
  U('suffix', 'suffix structures', 'suffix arrays & automata', 'strings', [2100, 2700], ['string suffix structures'], ['suffix-array', 'suffix-automaton', 'suffix-tree'], ['kmp']),
  // the top end
  U('treeadv', 'HLD & centroid', 'heavy-light, centroid decomposition, small-to-large', 'trees', [2200, 2800], [], [], ['lca', 'segtree'], { cfAll: ['trees', 'data structures'] }),
  U('dpopt', 'DP optimisations', 'DP optimisations: convex hull trick, D&C, Knuth', 'dp', [2200, 2800], [], ['li-chao-tree'], ['seqdp', 'segtree'], { cfAll: ['dp', 'data structures'] }),
  U('fft', 'FFT', 'FFT & convolutions', 'math', [2300, 2900], ['fft'], [], ['combin']),
  U('dsadv', 'advanced DS', 'treaps, persistence & other advanced structures', 'ds', [2300, 2900], ['data structures'], ['treap', 'persistent-data-structure', 'splay-tree'], ['lazy']),
];
export const UNIT_BY_KEY = Object.fromEntries(UNITS.map(u => [u.key, u]));

// LeetCode only (Codeforces off in Options): the units LeetCode has too few
// problems for (fewer than NEED in the band, or TOP_NEED in its upper half,
// in the bundled catalog; tests/curriculum.test.js checks) are left out, and
// what came after one builds on what it built on instead.
export const LC_SKIP = ['constructive', 'interactive', 'mst', 'lca', 'probdp', 'ternary', 'meetmid', 'matrix', 'scc', 'flows',
                        'crt', 'sqrt', 'geo2', 'suffix', 'treeadv', 'dpopt', 'fft', 'dsadv'];
function withoutUnits(units, skip) {
  const gone = new Set(skip), byKey = Object.fromEntries(units.map(u => [u.key, u]));
  const through = (k) => (gone.has(k) ? byKey[k].after.flatMap(through) : [k]);
  return units.filter(u => !gone.has(u.key)).map(u => {
    const after = [...new Set(u.after.flatMap(through))];
    return after.join() === u.after.join() ? u : { ...u, after };
  });
}
export const LC_UNITS = withoutUnits(UNITS, LC_SKIP);
/** The curriculum for the sites you practise on. */
export const unitsFor = ({ codeforces = true } = {}) => (codeforces ? UNITS : LC_UNITS);

// Each LeetCode difficulty covers a stretch of the Codeforces scale, about
// where those problems sit there; acceptance places a problem within it
// (10% accepted is the top of its range, 90% the bottom). Rough on purpose,
// but it spans the whole curriculum: Hards reach the top units.
export const LC_TIERS = { Easy: [800, 1200], Medium: [1200, 1900], Hard: [1800, 2600] };
const LOGIT_MAX = Math.log10(9);           // acceptance clamped to 10–90%
/** A LeetCode problem on the Codeforces scale. */
export function lcRating(item) {
  const tier = LC_TIERS[item?.difficulty];
  if (!tier) return null;
  const a = Math.min(0.9, Math.max(0.1, (item.acRate ?? 50) / 100));
  const t = (Math.log10((1 - a) / a) + LOGIT_MAX) / (2 * LOGIT_MAX);
  return Math.round(tier[0] + t * (tier[1] - tier[0]));
}

/**
 * A problem in the curriculum's terms: { slug, site, rating, cfTags?, lcTags? }.
 * Does it belong to the unit? Right kind of problem, rated around its band.
 */
export function inUnit(unit, p) {
  if (p.rating == null) return false;
  if (p.rating < unit.band[0] - BAND_SLACK.below || p.rating > unit.band[1] + BAND_SLACK.above) return false;
  if (p.site === 'codeforces') {
    const tags = p.cfTags || [];
    if (unit.cfAll && !unit.cfAll.every(t => tags.includes(t))) return false;
    return unit.cf.length ? tags.some(t => unit.cf.includes(t)) : !!unit.cfAll;
  }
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
export function curriculumState(solves, { units = UNITS, drills = [], need = {}, focus = null } = {}) {
  // units: unitsFor(...), all of them or LeetCode's; drills: the coach's extra
  // branches (lib/coach.js), units of their own that hang off a unit and don't
  // gate anything; need: per-unit solve targets the coach raised or lowered;
  // focus: the units it says to work on now
  const all = [...units, ...drills];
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
                   last: list.reduce((m, s) => Math.max(m, s.t), 0) || null,
                   // the solves themselves, oldest first (the ICPC graph draws one dot each)
                   solved: list.sort((a, b) => a.t - b.t).map(s => ({ slug: s.slug, t: s.t, title: s.title, url: s.url, site: s.site, rating: s.rating })) };
  }
  for (const u of units) out[u.key].open = u.after.every(k => out[k].done);
  for (const d of drills) out[d.key].open = true;          // the coach opened it
  const state = all.map(u => out[u.key]);
  // current: the coach's focus when it names open units; otherwise two open
  // units, one to finish (the furthest along) and one new ground (the
  // earliest in curriculum order). Only finishing would never start a unit
  // LeetCode can't help with (constructive); only order would leave a
  // nearly-done unit hanging.
  const open = state.filter(u => u.open && !u.done);
  const current = (focus || []).filter(k => out[k]?.open && !out[k].done).slice(0, 2);
  if (!current.length) {
    const core = open.filter(u => !u.drill);
    const furthest = core.filter(u => u.n + u.top > 0).sort((a, b) => (b.n + b.top) - (a.n + a.top))[0];
    if (furthest) current.push(furthest.key);
    for (const u of core) { if (current.length >= 2) break; if (!current.includes(u.key)) current.push(u.key); }
  }
  return { units: state, current };
}

/**
 * Today's problems.
 * state:      curriculumState(...)
 * pool:       candidate problems you haven't tried [{ slug, site, rating, cfTags/lcTags, title, ... }]
 * pOf(p):     predicted chance you solve it
 * review:     the sister for your biggest Due-now area, or null ({ slug, ... })
 * n:          how many (2–DAILY_MAX)
 * rng():      [0,1) for tie-breaks, seeded per day so the set is stable
 * → [{ slot: 'learn'|'stretch'|'review', unit, p, ...problem }]
 */
export function pickDaily({ state, pool, pOf, review = null, n = 4, rng = Math.random }) {
  n = Math.max(2, Math.min(DAILY_MAX, n | 0));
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
