// Goal growth: your solved problems as rings around the goal.
//
//   rings      difficulty: easy (inner), medium, hard (outer)
//   arcs       topics — fixed order, each arc sized by how many you've done
//   position   along a topic's arc, problems follow the "built on" tree
//              (depth-first leaf order, as in hierarchical edge bundling), so
//              a problem sits beside the one it built on — even across rings;
//              each ring then spreads its own dots so neighbours never touch
//   links      "built on" links bow inward inside their topic; links between
//              topics are bundled through the middle (Holten, "Hierarchical
//              Edge Bundles", 2006), kept faint
//   dots       colour = topic (brighter where you've done more); a touch
//              brighter if recent
//
//   phases     pick a prep phase below the graph to light up just the problems
//              first solved in it; the rest fade back but keep their places
//   strength   not drawn on the ring (bars, glows and dot tints were all tried
//              and dropped): hover a label, or open a topic, for the number
//              (lib/strength.js — how cleanly you solve, not how often)
//   subtopics  click a topic's label to open it: its problems slide round to
//              fill the circle, split by subtopic (lib/subtopics.js), each with
//              its own strength. Esc or "all topics" goes back; click a
//              subtopic's label for a problem to try there
//
//   ICPC       the ICPC pill swaps in the curriculum's ring: its topics, every
//              problem you've solved on Codeforces or LeetCode by rating, and
//              the curriculum drawn over it as a tree (treeLayout) that grows
//              outward as units are done. Click a unit for problems to try.
//
// Zoom with a pinch or ⌘/Ctrl+scroll, drag to pan, double-click to zoom in;
// plain scrolling still scrolls the page. Geometry is built once per data
// change into batched Path2D objects; zoom/pan only change the transform.

import { TOPICS, primaryTopic, tagTopic } from '../lib/topics.js';
import { subtopicOf, subtopicList, subtopicsMatching } from '../lib/subtopics.js';

export { primaryTopic };
const TAU = Math.PI * 2;

// Circle order, labels and hues: NeetCode's roadmap (lib/topics.js).
const LABEL = Object.fromEntries(TOPICS.map(t => [t.key, t.label]));
const topicLabel = (t) => LABEL[t] || String(t).replace(/-/g, ' ');
const TOPIC_HUE = Object.fromEntries(TOPICS.map(t => [t.key, t.hue]));
const hsla = (h, l, a) => `hsla(${h}, 42%, ${l}%, ${a.toFixed(3)})`;


// Neutral colours come from the page's theme tokens (newtab.css).
const TOKENS = {
  edge: ['--stem', 'rgba(206,210,217,0.4)'], hi: ['--stem-hi', 'rgba(206,210,217,0.95)'],
  ring: ['--ring', 'rgba(206,210,217,0.16)'], label: ['--label', 'rgba(206,210,217,0.5)'],
  bg: ['--bg', '#17181b'],
};
const TONES = ['old', 'mid', 'recent', 'today'];
let COLORS = {};
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  COLORS = {};
  for (const [k, [v, fb]] of Object.entries(TOKENS)) COLORS[k] = cs.getPropertyValue(v).trim() || fb;
}
if (typeof document !== 'undefined') readColors();

/**
 * How related two problems are, and why. LeetCode's curated Similar
 * Questions beat everything; otherwise shared topic tags (Jaccard) plus a
 * bonus for the same NeetCode pattern ("Sliding Window", "1-D DP", …).
 */
export function relate(p, q) {
  if ((p.similar || []).includes(q.slug) || (q.similar || []).includes(p.slug)) return { score: 2, via: 'similar' };
  const a = new Set(p.tags || []);
  let inter = 0;
  for (const t of q.tags || []) if (a.has(t)) inter += 1;
  const union = a.size + (q.tags || []).length - inter;
  const j = union ? inter / union : 0;
  const samePattern = !!(p.pattern && p.pattern === q.pattern);
  return { score: j + (samePattern ? 0.35 : 0), via: samePattern ? 'pattern' : j > 0 ? 'topics' : 'topic' };
}

/**
 * Continuous difficulty in [0, 1]: LeetCode's label plus its acceptance rate,
 * on the scale of the recommender's difficulty prior (lib/model.js priorBeta).
 */
export function difficultyScore(p) {
  const a = Math.min(0.9, Math.max(0.1, (p.acRate ?? 50) / 100));
  const off = { Easy: -150, Medium: 0, Hard: 200 }[p.difficulty] ?? 0;
  const beta = 240 * Math.log10((1 - a) / a) + off;
  return Math.min(1, Math.max(0, (beta + 330) / 700));
}

const ringOf = (p) => (p.difficulty === 'Easy' ? 0 : p.difficulty === 'Hard' ? 2 : 1);
const DAY = 86400000;

/**
 * Positions as close as possible (least squares) to `ideal` (ascending), at
 * least `g` apart, inside [lo, hi]: isotonic regression (pool adjacent
 * violators) on ideal[i] − i·g, clamped. O(n). Exported for tests.
 */
export function spread(ideal, g, lo, hi) {
  const blocks = [];
  ideal.forEach((v, i) => {
    let b = { sum: v - i * g, cnt: 1 };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].cnt >= b.sum / b.cnt) {
      const prev = blocks.pop();
      b = { sum: prev.sum + b.sum, cnt: prev.cnt + b.cnt };
    }
    blocks.push(b);
  });
  const top = hi - (ideal.length - 1) * g, out = [];
  for (const b of blocks) {
    const q = Math.max(lo, Math.min(top, b.sum / b.cnt));
    for (let k = 0; k < b.cnt; k++) out.push(q + out.length * g);
  }
  return out;
}

// The arcs of the full graph: NeetCode's topics.
const TOPIC_GROUPS = TOPICS.map(t => ({ key: t.key, label: t.label, hue: t.hue }));
const topicOfProblem = (p) => primaryTopic(p.tags, p.pattern);
const alsoTopics = (p) => (p.tags || []).map(tagTopic).filter(Boolean);

/** An opened topic's arcs: its subtopics, in hues around the topic's own. */
export function subtopicGroups(topic) {
  const list = subtopicList(topic), n = list.length;
  const base = TOPIC_HUE[topic] ?? 220, step = n > 1 ? Math.min(22, 120 / (n - 1)) : 0;
  return {
    groups: list.map((g, i) => ({ ...g, hue: (base + (i - (n - 1) / 2) * step + 360) % 360 })),
    groupOf: (p) => subtopicOf(topic, p.tags || []),
    alsoOf: (p) => subtopicsMatching(topic, p.tags || []),
  };
}

/**
 * Pure layout: problems -> positioned nodes, rings, arcs, links. Exported for
 * tests. Arcs are topics unless `groups` says otherwise (an opened topic's
 * subtopics): groupOf(p) picks a problem's arc, alsoOf(p) the other arcs it
 * belongs to (for links between arcs).
 */
export function layout(problems, {
  size, width = size, height = size, target, now = Date.now(),
  groups = TOPIC_GROUPS, groupOf = topicOfProblem, alsoOf = alsoTopics, keepEmpty = false,
}) {
  const cx = width / 2, cy = height / 2;
  const R = height / 2 - 52;
  const r0 = Math.max(80, height * 0.11);                      // room for the goal text
  const n = problems.length;
  const scale = Math.max(1, Math.min(1.8, R / 254));
  const rings = [0.42, 0.76, 0.97].map(f => r0 + (R - r0) * f);
  // centre-to-centre spacing a ring aims for; a crowded ring settles for even spacing
  const SPACING = 2.6 * 2.8 * Math.sqrt(scale) + 2;
  const ringGap = [Infinity, Infinity, Infinity];

  // topic arcs, sized by the topic's most crowded ring (dots per unit of
  // circumference), so no topic's inner ring ends up packed tighter than the
  // rest; a floor keeps small topics legible
  const counts = {}, perRingCount = {};
  for (const p of problems) {
    p._topic = groupOf(p);
    counts[p._topic] = (counts[p._topic] || 0) + 1;
    (perRingCount[p._topic] ??= [0, 0, 0])[ringOf(p)] += 1;
  }
  const GROUP = Object.fromEntries(groups.map(g => [g.key, g]));
  // keepEmpty (the ICPC ring): every arc stays, even with nothing solved
  // there yet, so the curriculum has somewhere to grow into
  const present = groups.map(g => g.key).filter(t => keepEmpty || counts[t]);
  const maxCount = Math.max(1, ...present.map(t => counts[t] || 0));
  const GAP = present.length > 1 ? 0.035 : 0;
  const usable = TAU - GAP * present.length;
  let wts = present.map(t => Math.max(3 / rings[1], ...(perRingCount[t] || [0, 0, 0]).map((c, j) => c / rings[j])));
  if (keepEmpty) { const avg = wts.reduce((a, b) => a + b, 0) / (wts.length || 1); wts = wts.map(w => Math.max(w, 0.45 * avg)); }
  const wsum = wts.reduce((a, b) => a + b, 0) || 1;
  const sectors = {};
  let a = -Math.PI / 2 + GAP / 2;
  present.forEach((t, i) => {
    const span = usable * (wts[i] / wsum);
    sectors[t] = {
      topic: t, label: GROUP[t].label, start: a, span, mid: a + span / 2, count: counts[t] || 0, nodes: [],
      hue: GROUP[t].hue ?? 220, intensity: 0.3 + 0.7 * Math.sqrt((counts[t] || 0) / maxCount),
    };
    a += span + GAP;
  });

  // "built on" links: within a topic, each problem's parent is the earlier
  // problem it's most related to (ties to the most recent)
  const items = problems.map((p, k) => ({ p, k, parent: null, via: 'start', kids: [], size: 0 }));
  const bySec = {};
  for (const it of items) (bySec[it.p._topic] ??= []).push(it);
  for (const list of Object.values(bySec)) {
    list.forEach((it, i) => {
      let best = -1;
      for (let j = 0; j < i; j++) {
        const rel = relate(it.p, list[j].p);
        if (rel.score >= best) { best = rel.score; it.parent = list[j]; it.via = rel.via; }
      }
      if (it.parent) it.parent.kids.push(it);
    });
  }
  const sizeOf = (it) => (it.size ||= 1 + it.kids.reduce((s, c) => s + sizeOf(c), 0));

  // order each topic depth-first through its tree; small subtrees first, so a
  // problem's direct "leaves" sit right beside it and big branches stay together
  const nodes = [];
  for (const [topic, list] of Object.entries(bySec)) {
    const sec = sectors[topic];
    const order = [];
    const stack = list.filter(it => !it.parent).reverse();
    while (stack.length) {
      const it = stack.pop();
      order.push(it);
      const kids = [...it.kids].sort((x, y) => sizeOf(y) - sizeOf(x) || y.k - x.k);   // popped smallest-first
      for (const c of kids) stack.push(c);
    }
    // place: each problem's ideal angle comes from the tree order across the
    // topic's arc; then each ring spreads its own dots — as close to those
    // angles as it can, never closer than SPACING (or evenly, when full).
    // Radius is exactly the difficulty ring: one layer per ring.
    const step = sec.span / Math.max(1, order.length);
    const perRing = [[], [], []];
    order.forEach((it, i) => { it.ideal = sec.start + step * (i + 0.5); perRing[ringOf(it.p)].push(it); });
    perRing.forEach((list, ring) => {
      if (!list.length) return;
      const r = rings[ring];
      const g = Math.min(SPACING / r, sec.span / list.length);
      const angs = spread(list.map(it => it.ideal), g, sec.start + g / 2, sec.start + sec.span - g / 2);
      list.forEach((it, j) => { it.ang = angs[j]; });
      ringGap[ring] = Math.min(ringGap[ring], g * r);
    });
    order.forEach((it) => {
      const p = it.p;
      const ring = ringOf(p);
      const ang = it.ang;
      const r = rings[ring];
      const age = now - p.t;
      const sameDay = new Date(p.t).toDateString() === new Date(now).toDateString();
      const node = {
        ...p, k: it.k, r, ang, ring, x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r,
        via: it.via, parentTitle: it.parent ? it.parent.p.title : null,
        dot: 0,                                    // set below, once every ring is placed
        sec: topic,
        tone: p.undated ? 'old' : sameDay ? 'today' : age < 7 * DAY ? 'recent' : age < 60 * DAY ? 'mid' : 'old',
      };
      it.node = node;
      sec.nodes.push(node);
      nodes.push(node);
    });
  }
  // one dot size for every ring, shrunk just enough that the tightest
  // neighbours still show a gap
  const tight = Math.min(...ringGap);
  const base = Math.min(2.8 * Math.sqrt(scale), Math.max(1.8, (tight - 2.2) / 2));
  for (const nd of nodes) nd.dot = base * (nd.ring === 0 ? 0.92 : nd.ring === 2 ? 1.1 : 1);
  const index = new Map(nodes.map((nd, i) => [nd, i]));
  for (const it of items) {
    it.node.par = it.parent ? index.get(it.parent.node) : -1;
    if (it.parent) (it.parent.node.kids ||= []).push(index.get(it.node));
  }

  // cross-topic links: a problem that also belongs to other topics (its tags,
  // or a LeetCode similar question placed elsewhere) links to the most related
  // problem there — top two per problem
  const bySlug = Object.fromEntries(nodes.map(nd => [nd.slug, nd]));
  const cross = new Map();
  const addCross = (x, y, score) => {
    const key = x.slug < y.slug ? `${x.slug}|${y.slug}` : `${y.slug}|${x.slug}`;
    if (!cross.has(key) || cross.get(key).score < score) cross.set(key, { a: x, b: y, score });
  };
  for (const nd of nodes) {
    const picks = [];
    for (const sl of nd.similar || []) {
      const q = bySlug[sl];
      if (q && q.sec !== nd.sec) picks.push({ q, score: 2 });
    }
    const own = new Set();
    for (const topic of alsoOf(nd)) if (topic !== nd.sec && sectors[topic]) own.add(topic);
    if (own.size) nd.alsoIn = [...own];
    for (const topic of own) {
      let best = null, bs = 0.34;
      for (const q of sectors[topic].nodes) {
        const rel = relate(nd, q);
        if (rel.score > bs) { bs = rel.score; best = q; }
      }
      if (best) picks.push({ q: best, score: bs });
    }
    picks.sort((x, y) => y.score - x.score).slice(0, 2).forEach(({ q, score }) => addCross(nd, q, score));
  }
  const crossLinks = [...cross.values()];
  for (const c of crossLinks) {
    (c.a.cross ||= []).push(c.b);
    (c.b.cross ||= []).push(c.a);
  }

  // topic labels just past the outermost dot of the topic
  for (const sec of Object.values(sectors)) {
    const outer = sec.nodes.reduce((m, nd) => Math.max(m, nd.r), rings[2]);
    sec.labelR = outer + 18 * Math.sqrt(scale);
  }

  return { cx, cy, R, r0, n, target, nodes, scale, rings, crossLinks, sectors: Object.values(sectors) };
}

// ------------------------------------------------- the ICPC curriculum ----
// Units of the curriculum (lib/curriculum.js) drawn as a tree growing out of
// the hub, through the empty middle, toward the ring of problems: a unit's
// distance from the centre is its depth (how many units it builds on, in a
// chain), and it points at its topic's arc, where its problems are.
//   done   a small filled dot          now   an outlined dot, labelled
//   open   a faint outline             next  a dotted outline (opens once
//                                             what it needs is done)
// Units further out aren't drawn yet, so the tree grows as you go. Hover a
// unit and the problems that count toward it light up on the ring.
export function unitState(u, byKey, current = []) {
  if (u.done) return 'done';
  if (u.open) return current.includes(u.key) ? 'now' : 'open';
  return u.after.every(k => byKey[k]?.done || byKey[k]?.open) ? 'next' : null;
}
export function unitDepths(units) {
  const byKey = Object.fromEntries(units.map(u => [u.key, u])), depth = {};
  const d = (u) => (depth[u.key] ??= u.after.length ? 1 + Math.max(...u.after.map(k => (byKey[k] ? d(byKey[k]) : 0))) : 0);
  for (const u of units) d(u);
  return depth;
}
export function treeLayout(L, units = [], current = []) {
  const byKey = Object.fromEntries(units.map(u => [u.key, u]));
  const depth = unitDepths(units);
  const maxD = Math.max(1, ...Object.values(depth));
  const rIn = L.r0 + 8, rOut = L.rings[0] - 18;
  const byTopic = {};
  for (const u of units) (byTopic[u.topic] ??= []).push(u);
  const nodes = [], at = {};
  for (const [topic, list] of Object.entries(byTopic)) {
    const sec = L.sectors.find(x => x.topic === topic);
    if (!sec) continue;
    // every unit has a fixed place, drawn or not, so nothing moves as the tree grows;
    // a topic's units fan across the middle of its arc, shallow to deep
    const sorted = [...list].sort((a, b) => depth[a.key] - depth[b.key] || a.band[0] - b.band[0]);
    const fan = Math.min(sec.span * 0.7, 0.5);
    sorted.forEach((u, i) => {
      const ang = sec.mid + (sorted.length > 1 ? (i / (sorted.length - 1) - 0.5) * fan : 0);
      const r = rIn + (rOut - rIn) * (depth[u.key] + 0.5) / (maxD + 1);
      const state = unitState(u, byKey, current);
      const nd = { ...u, depth: depth[u.key], ang, r, x: L.cx + Math.cos(ang) * r, y: L.cy + Math.sin(ang) * r, state, hue: sec.hue };
      at[u.key] = nd;
      if (state) nodes.push(nd);
    });
  }
  const links = [];
  for (const nd of nodes) for (const k of nd.after) if (at[k]?.state) links.push({ a: at[k], b: nd, faint: nd.state === 'next' });
  return { nodes, links, step: (rOut - rIn) / (maxD + 1) };
}
// parent (inner) to child (outer), the radial-tree way: out from the parent,
// round an arc just outside its layer, then out to the child. Nothing crosses
// the middle, and a parent's branches share their arc.
function treeLinkPath(path, L, a, b, step) {
  const rm = a.r + step * 0.5;
  const a0 = a.ang;
  let a1 = b.ang;
  while (a1 - a0 > Math.PI) a1 -= TAU;
  while (a1 - a0 < -Math.PI) a1 += TAU;
  path.moveTo(a.x, a.y);
  path.lineTo(L.cx + Math.cos(a0) * rm, L.cy + Math.sin(a0) * rm);
  path.arc(L.cx, L.cy, rm, a0, a1, a1 < a0);
  path.lineTo(b.x, b.y);
}

// "built on" links bow inward along the topic; cross-topic links bundle
// through hubs near the centre (one hub per topic).
function linkPath(path, L, a, b) {
  path.moveTo(a.x, a.y);
  if (a.sec === b.sec) {
    const m = Math.atan2(Math.sin(a.ang) + Math.sin(b.ang), Math.cos(a.ang) + Math.cos(b.ang));
    const rr = Math.min(a.r, b.r) - (L.R - L.r0) * 0.07;
    path.quadraticCurveTo(L.cx + Math.cos(m) * rr, L.cy + Math.sin(m) * rr, b.x, b.y);
  } else {
    const hub = (nd) => {
      const s = L.sectors.find(x => x.topic === nd.sec);
      const hr = L.r0 + (L.R - L.r0) * 0.06;
      return [L.cx + Math.cos(s.mid) * hr, L.cy + Math.sin(s.mid) * hr];
    };
    const [hax, hay] = hub(a), [hbx, hby] = hub(b);
    path.bezierCurveTo(hax, hay, hbx, hby, b.x, b.y);
  }
}

/**
 * Everything static, batched once per data or phase change (content
 * coordinates). With a phase picked, problems outside it — and links that
 * touch them — go into separate faint batches.
 */
const STAR = '__starred';                       // the ★ filter, alongside the phases
const inFilter = (nd, f) => !f || (f === STAR ? !!nd.starred : (nd.phases ? nd.phases.includes(f) : nd.phase === f));
function buildPaint(L, phase = null) {
  for (const nd of L.nodes) nd.inPhase = inFilter(nd, phase);
  const hueOf = {};
  for (const sec of L.sectors) hueOf[sec.topic] = sec.hue;
  for (const sec of L.sectors) sec.inCount = sec.nodes.reduce((n, nd) => n + (nd.inPhase ? 1 : 0), 0);
  const paint = { tone: {} };
  for (const sec of L.sectors) {
    const I = sec.intensity;
    paint.tone[sec.topic] = {
      old: hsla(sec.hue, 58 + 10 * I, 0.42 + 0.5 * I),
      mid: hsla(sec.hue, 61 + 10 * I, 0.48 + 0.5 * I),
      recent: hsla(sec.hue, 66 + 8 * I, 0.6 + 0.4 * I),
      today: hsla(sec.hue, 76, 0.97),
    };
  }
  paint.hue = hueOf;
  paint.links = new Path2D();
  paint.linksDim = new Path2D();
  for (const nd of L.nodes) {
    if (nd.par < 0) continue;
    const pa = L.nodes[nd.par];
    linkPath(nd.inPhase && pa.inPhase ? paint.links : paint.linksDim, L, pa, nd);
  }
  paint.cross = new Path2D();
  for (const { a, b } of L.crossLinks) if (a.inPhase && b.inPhase) linkPath(paint.cross, L, a, b);
  return paint;
}

/**
 * Mount the view. Returns { update(view), fail(msg), retheme() }.
 * view: { goal, progress: { done, target, pct, daysLeft, perDay }, problems, now }
 */
export function mountGrowth(root, { onOpen, onTopic, onUnit, onOpenSuggestion } = {}) {
  root.innerHTML = `
    <div class="growth-stage">
      <canvas class="growth-canvas"></canvas>
      <div class="growth-hub">
        <div class="growth-goal"></div>
        <div class="growth-count"><span class="growth-done">…</span><span class="growth-target"></span></div>
        <div class="growth-pace"></div>
        <button type="button" class="growth-back" hidden>← all topics</button>
      </div>
      <div class="growth-zoom" hidden>
        <button type="button" data-z="in" title="Zoom in" aria-label="Zoom in">+</button>
        <button type="button" data-z="out" title="Zoom out" aria-label="Zoom out">−</button>
        <button type="button" data-z="reset" title="Reset view" aria-label="Reset view">⤢</button>
      </div>
      <div class="growth-tip" hidden></div>
      <div class="growth-suggest" role="dialog" aria-label="Suggested problem" hidden></div>
    </div>
    <div class="growth-phases" role="tablist" aria-label="Prep phase" hidden></div>`;
  const stage = root.querySelector('.growth-stage');
  const canvas = root.querySelector('.growth-canvas');
  const hub = root.querySelector('.growth-hub');
  const tip = root.querySelector('.growth-tip');
  const zoomUi = root.querySelector('.growth-zoom');
  const phaseBar = root.querySelector('.growth-phases');
  const sug = root.querySelector('.growth-suggest');
  const backBtn = root.querySelector('.growth-back');
  let labelBoxes = [], hoverLabel = null, sugState = null;
  // the opened topic (null = every topic), and the slide between the two
  let focus = null, morph = null, linksIn = 0;
  const MORPH_MS = 950, LINKS_IN_MS = 350;
  const strengthIn = (fk, key) => (fk ? view?.strength?.subs?.[fk]?.[key] : view?.strength?.topics?.[key]) || null;
  const secLabel = (key) => L?.sectors.find(x => x.topic === key)?.label || topicLabel(key);
  let L = null, paint = null, view = null, hover = null, W = 0, H = 0, dpr = 1;
  // the picked prep phase (null = all), remembered per browser
  let phase = null;
  try { phase = localStorage.getItem('lcanki.phase') || null; } catch (e) { /* storage blocked */ }
  const starCount = () => (view?.problems || []).reduce((n, p) => n + (p.starred ? 1 : 0), 0);
  const phaseInfo = (id) => id === STAR
    ? (starCount() ? { id: STAR, name: 'Starred', count: starCount(), star: true } : null)
    : view?.phases?.find(p => p.id === id) || null;
  // view transform: screen = content * s + (tx, ty)
  let s = 1, tx = 0, ty = 0;
  const MIN_S = 1, MAX_S = 6;

  function resize() {
    W = Math.min(stage.clientWidth || 1000, 1500);
    H = Math.round(Math.min(W * 0.72, Math.max(620, innerHeight * 0.86), 1060));
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    stage.style.height = `${H}px`;
  }
  const isIcpc = () => view?.mode === 'icpc';
  let tree = null, hoverUnit = null;
  function layoutFor(f) {
    if (!view) return layout([], { width: W, height: H, target: 1 });
    const opts = { width: W, height: H, target: view.progress.target, now: view.now };
    const probs = view.problems.map(p => ({ ...p }));
    if (isIcpc()) {
      return layout(probs, { ...opts, keepEmpty: true, groups: view.topics, groupOf: (p) => p.icpcTopic, alsoOf: () => [] });
    }
    return f ? layout(probs.filter(p => topicOfProblem(p) === f), { ...opts, ...subtopicGroups(f) }) : layout(probs, opts);
  }
  // "your weakest", "2nd strongest"… among the arcs on screen, for the label card
  function strengthRank(fk, key) {
    const keys = (L?.sectors || []).map(sec => sec.topic).filter(k => strengthIn(fk, k)?.sure);
    if (keys.length < 4 || !keys.includes(key)) return null;
    const order = keys.sort((a, b) => strengthIn(fk, a).p - strengthIn(fk, b).p);
    const i = order.indexOf(key), n = order.length, what = fk ? 'subtopic' : 'topic';
    const nth = (k) => (k === 0 ? '' : `${['2nd', '3rd'][k - 1]} `);
    if (i < 3) return `your ${nth(i)}weakest ${what}`;
    if (n - 1 - i < 3) return `your ${nth(n - 1 - i)}strongest ${what}`;
    return null;
  }
  function relayout() {
    morph = null;
    L = layoutFor(focus);
    paint = buildPaint(L, phase);
    tree = isIcpc() ? treeLayout(L, view.units, view.current) : null;
    settleVisuals();
  }

  // The canvas is centred in the stage; the hub sits over the centre and
  // follows it when you pan or zoom.
  function placeHub() {
    if (!L) return;
    const off = (stage.clientWidth - W) / 2;
    hub.style.left = `${off + tx + L.cx * s}px`;
    hub.style.top = `${ty + L.cy * s}px`;
    const fade = s >= 1.6 ? 0 : 1 - (s - 1) / 0.6;
    hub.style.opacity = String(fade);
    hub.style.visibility = fade === 0 ? 'hidden' : 'visible';
  }

  let pending = false;
  function requestDraw() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; draw(); });
  }

  // ------------------------------------------------ filter transitions ----
  // Each dot has a visual state — a: topic colour (1) vs faded grey (0),
  // g: glow — that eases between states when the filter changes: a soft
  // pastel glow rises behind the picked dots while the rest fade back.
  // Dots keep their size.
  const V_NORMAL = { a: 1, g: 0 }, V_PICK = { a: 1, g: 1 }, V_FADE = { a: 0, g: 0 };
  // phase to phase is a slow drift; into or out of All is quicker
  const BETWEEN_MS = 1100, FROM_ALL_MS = 600;
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let anim = null;
  const targetOf = (nd) => (!phase ? V_NORMAL : nd.inPhase ? V_PICK : V_FADE);
  function settleVisuals() {
    anim = null;
    if (L) for (const nd of L.nodes) nd.vis = { ...targetOf(nd) };
  }
  function startTransition(ms) {
    if (reducedMotion || !L) { settleVisuals(); requestDraw(); return; }
    for (const nd of L.nodes) { nd.from = { ...(nd.vis || targetOf(nd)) }; nd.to = targetOf(nd); }
    anim = { start: performance.now(), ms };
    requestDraw();
  }
  function stepTransition() {
    const t = Math.min(1, (performance.now() - anim.start) / anim.ms);
    const e = (1 - Math.cos(Math.PI * t)) / 2;                                // gentle sine ease
    for (const nd of L.nodes) {
      const f = nd.from, to = nd.to;
      nd.vis = { a: f.a + (to.a - f.a) * e, g: f.g + (to.g - f.g) * e };
    }
    if (t >= 1) anim = null;
  }
  // link brightness from the dots at its ends: normal 0.2, picked 0.34, faded 0.03
  const linkW = (v) => 0.03 + v.a * 0.17 + v.g * 0.12;

  function draw() {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!L) return;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * tx, dpr * ty);
    const { cx, cy } = L;
    const k = Math.sqrt(s);              // strokes and dots grow with √zoom

    // the three rings, barely there, unlabelled
    ctx.save();
    ctx.strokeStyle = COLORS.ring;
    ctx.lineWidth = 1 / s;
    ctx.setLineDash([2 / s, 7 / s]);
    for (const r of L.rings) { ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke(); }
    ctx.restore();

    ctx.lineCap = 'round';
    if (morph) { drawMorph(ctx, k); return; }
    if (tree) drawTreeLinks(ctx, k);
    const lf = linkFade();                       // links ease in once a slide lands
    if (anim) stepTransition();
    if (!phase && !anim) {
      // the plain view: everything batched
      ctx.strokeStyle = `rgba(206,210,217,${(0.06 * lf).toFixed(3)})`;
      ctx.lineWidth = 0.7 / k;
      ctx.stroke(paint.cross);
      ctx.lineWidth = 0.9 / k;
      ctx.strokeStyle = `rgba(206,210,217,${(0.2 * lf).toFixed(3)})`;
      ctx.stroke(paint.links);
      // dots: one fill per (topic, tone)
      for (const sec of L.sectors) {
        for (const tone of TONES) {
          let any = false;
          ctx.beginPath();
          for (const nd of sec.nodes) {
            if (nd.tone !== tone) continue;
            const r = nd.dot / k;
            ctx.moveTo(nd.x + r, nd.y);
            ctx.arc(nd.x, nd.y, r, 0, TAU);
            any = true;
          }
          if (!any) continue;
          ctx.fillStyle = paint.tone[sec.topic][tone];
          ctx.fill();
        }
      }
    } else {
      // a filter is on, or on its way: every link and dot from its state
      const strokeBuckets = (pairs, alphaOf, width) => {
        const buckets = new Map();
        for (const [a, b] of pairs) {
          const al = Math.round(alphaOf(a, b) * lf * 200) / 200;
          if (al < 0.005) continue;
          let p = buckets.get(al);
          if (!p) buckets.set(al, p = new Path2D());
          linkPath(p, L, a, b);
        }
        ctx.lineWidth = width;
        for (const [al, p] of buckets) { ctx.strokeStyle = `rgba(206,210,217,${al})`; ctx.stroke(p); }
      };
      strokeBuckets(L.crossLinks.map(c => [c.a, c.b]), (a, b) => 0.06 * Math.min(a.vis.a, b.vis.a), 0.7 / k);
      strokeBuckets(L.nodes.filter(nd => nd.par >= 0).map(nd => [L.nodes[nd.par], nd]), (a, b) => Math.min(linkW(a.vis), linkW(b.vis)), 0.9 / k);

      // faded: one soft grey, by how far each has faded
      const greys = new Map();
      for (const nd of L.nodes) {
        const al = Math.round(0.09 * (1 - nd.vis.a) * 400) / 400;
        if (al <= 0) continue;
        let p = greys.get(al);
        if (!p) greys.set(al, p = new Path2D());
        const r = nd.dot / k;
        p.moveTo(nd.x + r, nd.y);
        p.arc(nd.x, nd.y, r, 0, TAU);
      }
      for (const [al, p] of greys) { ctx.fillStyle = `rgba(206,210,217,${al})`; ctx.fill(p); }

      // a soft pastel glow behind the picked ones, rising as they come in
      for (const nd of L.nodes) {
        if (nd.vis.g < 0.01) continue;
        const r = nd.dot / k, R = r * 5.5 + 5 / k, hue = paint.hue[nd.sec] ?? 220, g = nd.vis.g;
        const grad = ctx.createRadialGradient(nd.x, nd.y, r * 0.6, nd.x, nd.y, R);
        grad.addColorStop(0, `hsla(${hue}, 38%, 84%, ${(0.2 * g).toFixed(3)})`);
        grad.addColorStop(0.45, `hsla(${hue}, 38%, 84%, ${(0.07 * g).toFixed(3)})`);
        grad.addColorStop(1, `hsla(${hue}, 38%, 84%, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, R, 0, TAU);
        ctx.fill();
      }

      // the dots in colour, same size as ever: picked ones warm up to their
      // topic's bright tone, the rest fade out
      for (const nd of L.nodes) {
        if (nd.vis.a < 0.004) continue;
        const r = nd.dot / k;
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, r, 0, TAU);
        ctx.globalAlpha = nd.vis.a;
        ctx.fillStyle = paint.tone[nd.sec][nd.tone];
        ctx.fill();
        if (nd.vis.g > 0.01) {
          ctx.globalAlpha = nd.vis.a * nd.vis.g;
          ctx.fillStyle = paint.tone[nd.sec].recent;
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      if (anim) requestDraw();                   // next frame of the transition
    }
    if (lf < 1) requestDraw();

    if (hover) {
      // light this problem's links: what it built on, what built on it, and
      // its cross-topic links
      const p = new Path2D();
      if (hover.par >= 0) linkPath(p, L, L.nodes[hover.par], hover);
      for (const ci of hover.kids || []) linkPath(p, L, hover, L.nodes[ci]);
      for (const q of hover.cross || []) linkPath(p, L, hover, q);
      ctx.strokeStyle = COLORS.hi;
      ctx.lineWidth = 1.3 / k;
      ctx.stroke(p);
      ctx.beginPath();
      ctx.arc(hover.x, hover.y, hover.dot * 1.8 / k, 0, TAU);
      ctx.fillStyle = COLORS.hi;
      ctx.fill();
    }

    if (tree && hoverUnit) {
      // the problems that count toward the hovered unit, lit on the ring
      ctx.beginPath();
      for (const nd of L.nodes) {
        if (!(nd.inUnits || []).includes(hoverUnit.key)) continue;
        const r = nd.dot * 1.7 / k;
        ctx.moveTo(nd.x + r, nd.y);
        ctx.arc(nd.x, nd.y, r, 0, TAU);
      }
      ctx.fillStyle = hsla(hoverUnit.hue, 80, 0.95);
      ctx.fill();
    }
    if (tree) drawTreeUnits(ctx, k);
    drawLabels(ctx, L, focus, 1, true);
  }

  // The curriculum tree: links under the dots, units over them.
  function drawTreeLinks(ctx, k) {
    const solid = new Path2D(), faint = new Path2D();
    for (const l of tree.links) treeLinkPath(l.faint ? faint : solid, L, l.a, l.b, tree.step);
    ctx.save();
    ctx.strokeStyle = COLORS.label;
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 0.9 / k;
    ctx.stroke(solid);
    ctx.globalAlpha = 0.22;
    ctx.setLineDash([1.5 / k, 4 / k]);
    ctx.stroke(faint);
    if (hoverUnit) {
      const p = new Path2D();
      for (const l of tree.links) if (l.a === hoverUnit || l.b === hoverUnit) treeLinkPath(p, L, l.a, l.b, tree.step);
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = COLORS.hi;
      ctx.lineWidth = 1.2 / k;
      ctx.stroke(p);
    }
    ctx.restore();
  }
  function drawTreeUnits(ctx, k) {
    ctx.save();
    for (const u of tree.nodes) {
      const on = hoverUnit === u;
      const r = (u.state === 'now' ? 5 : u.state === 'done' ? 3.4 : 4) / k * (on ? 1.25 : 1);
      // a little clear space so the dots underneath don't crowd it
      ctx.beginPath();
      ctx.arc(u.x, u.y, r + 2 / k, 0, TAU);
      ctx.fillStyle = COLORS.bg;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(u.x, u.y, r, 0, TAU);
      if (u.state === 'done') {
        ctx.fillStyle = hsla(u.hue, 72, on ? 1 : 0.8);
        ctx.fill();
      } else {
        ctx.setLineDash(u.state === 'next' ? [1.2 / k, 2.4 / k] : []);
        ctx.lineWidth = (u.state === 'now' ? 1.4 : 1) / k;
        ctx.strokeStyle = u.state === 'now' ? hsla(u.hue, 74, on ? 1 : 0.95)
          : u.state === 'open' ? hsla(u.hue, 66, on ? 0.9 : 0.55) : COLORS.label;
        ctx.globalAlpha = u.state === 'next' && !on ? 0.6 : 1;
        ctx.stroke();
        ctx.setLineDash([]);
        if (u.state === 'now') {
          ctx.beginPath();
          ctx.arc(u.x, u.y, 1.3 / k, 0, TAU);
          ctx.fillStyle = hsla(u.hue, 74, 0.95);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
    // the units you're on now are named, quietly, just outside them
    ctx.font = `${11 / s}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';
    for (const u of tree.nodes) {
      if (u.state !== 'now' && hoverUnit !== u) continue;
      const c = Math.cos(u.ang), sn = Math.sin(u.ang), off = 10 / s;
      const lx = u.x + c * off, ly = u.y + sn * off;
      ctx.textAlign = Math.abs(c) < 0.3 ? 'center' : c > 0 ? 'left' : 'right';
      ctx.lineWidth = 3 / s;
      ctx.strokeStyle = COLORS.bg;
      ctx.strokeText(u.label, lx, ly + (Math.abs(c) < 0.3 ? sn * 4 / s : 0));
      ctx.fillStyle = COLORS.hi;
      ctx.globalAlpha = 0.85;
      ctx.fillText(u.label, lx, ly + (Math.abs(c) < 0.3 ? sn * 4 / s : 0));
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
  function unitAt(mx, my) {
    if (!tree) return null;
    const x = (mx - tx) / s, y = (my - ty) / s;
    let best = null, bd = Infinity;
    for (const u of tree.nodes) {
      const d = Math.hypot(u.x - x, u.y - y);
      if (d <= 8 / s && d < bd) { bd = d; best = u; }
    }
    return best;
  }
  function showUnitTip(u) {
    tip.textContent = '';
    const head = document.createElement('div');
    head.className = 'tip-head';
    const sw = document.createElement('i');
    sw.className = 'tip-dot';
    sw.style.background = hsla(u.hue, 72, 0.9);
    const b = document.createElement('b');
    b.textContent = u.label;
    head.append(sw, b);
    const meta = document.createElement('div');
    meta.className = 'tip-meta';
    const byKey = Object.fromEntries(view.units.map(x => [x.key, x]));
    meta.textContent = u.state === 'done' ? `done · ${u.n} solved cleanly`
      : u.state === 'next' ? `opens after ${u.after.filter(k => !byKey[k]?.done).map(k => byKey[k]?.label || k).join(' and ')}`
      : `${u.state === 'now' ? 'working on it' : 'open'} · ${Math.min(u.n, 5)} of 5 solved, ${Math.min(u.top, 2)} of 2 in the harder half`;
    const band = document.createElement('div');
    band.className = 'tip-from';
    band.textContent = `problems rated ${u.band[0]}–${u.band[1]}, Codeforces or LeetCode`;
    tip.append(head, meta, band);
    if (u.state !== 'next') {
      const hint = document.createElement('div');
      hint.className = 'tip-also';
      hint.textContent = 'click for a problem to try';
      tip.appendChild(hint);
    }
    tip.hidden = false;
    const off = (stage.clientWidth - W) / 2;
    const ax = off + u.x * s + tx, ay = u.y * s + ty;
    const tw = tip.offsetWidth || 220, th = tip.offsetHeight || 70;
    tip.style.left = `${ax + 14 + tw > off + W ? ax - 14 - tw : ax + 14}px`;
    tip.style.top = `${ay - th - 12 < 0 ? ay + 14 : ay - th - 12}px`;
  }
  // a unit's suggestions, in the same card as a subtopic's
  async function openUnitSuggest(u) {
    const sx = tx + u.x * s, sy = ty + u.y * s;
    const box = { x0: sx - 6, x1: sx + 6, y0: sy - 6, y1: sy + 6 };
    sugState = { unit: u.key, label: u.label, box, recs: null, i: 0 };
    tip.hidden = true;
    renderSuggest();
    requestDraw();
    let recs = [];
    try { recs = (await onUnit?.(u.key)) || []; } catch (e) { recs = []; }
    if (sugState?.unit !== u.key) return;
    sugState.recs = recs;
    renderSuggest();
  }

  function linkFade() {
    if (!linksIn) return 1;
    const t = (performance.now() - linksIn) / LINKS_IN_MS;
    if (t >= 1) { linksIn = 0; return 1; }
    return Math.max(0, t);
  }

  // Arc labels just outside the dots, a constant size while zoomed. Each is
  // a button: its box (canvas CSS px) is kept for hit-testing.
  function drawLabels(ctx, lay, fk, alpha, record) {
    if (record) labelBoxes = [];
    if (alpha < 0.01) return;
    const { cx, cy } = lay;
    ctx.font = `${12.5 / s}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';
    for (const sec of lay.sectors) {
      if (sec.span < 0.12) continue;
      const lx = cx + Math.cos(sec.mid) * sec.labelR, ly = cy + Math.sin(sec.mid) * sec.labelR;
      const align = Math.abs(Math.cos(sec.mid)) < 0.3 ? 'center' : Math.cos(sec.mid) > 0 ? 'left' : 'right';
      const text = `${sec.label} ${phase ? sec.inCount : sec.count}`;
      ctx.textAlign = align;
      const on = record && (hoverLabel === sec.topic || sugState?.sub === sec.topic);
      ctx.fillStyle = on ? COLORS.hi : COLORS.label;
      ctx.globalAlpha = alpha * (phase && !sec.inCount && !on ? 0.35 : 1);
      ctx.fillText(text, lx, ly);
      if (!record) continue;
      const w = ctx.measureText(text).width * s, sx = tx + lx * s, sy = ty + ly * s;
      const x0 = align === 'left' ? sx : align === 'right' ? sx - w : sx - w / 2;
      labelBoxes.push({ sec, x0: x0 - 6, x1: x0 + w + 6, y0: sy - 11, y1: sy + 11 });
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------- opening a topic ----
  // The topic's problems slide along their own difficulty rings (same radii
  // in both views) to fill the circle, re-coloured by subtopic; the rest fade
  // out where they are. Going back runs the same slide the other way.
  function setFocus(f) {
    if (f === focus || !view) return;
    const prev = L, prevPaint = paint, prevFocus = focus;
    focus = f;
    closeSuggest();
    clearHover();
    s = 1; tx = 0; ty = 0; setZoomed();
    L = layoutFor(focus);
    paint = buildPaint(L, phase);
    settleVisuals();
    backBtn.hidden = !focus;
    placeHub();
    setHub();
    renderPhases();
    if (reducedMotion || !prev) { requestDraw(); return; }
    const old = new Map(prev.nodes.map(nd => [nd.slug, nd]));
    const moving = [], incoming = [];
    for (const nd of L.nodes) {
      const o = old.get(nd.slug);
      if (!o) { incoming.push(nd); continue; }
      old.delete(nd.slug);
      let a1 = nd.ang;                           // the short way round
      while (a1 - o.ang > Math.PI) a1 -= TAU;
      while (a1 - o.ang < -Math.PI) a1 += TAU;
      moving.push({ nd, o, a0: o.ang, a1, r0: o.r, r1: nd.r });
    }
    morph = { start: performance.now(), ms: MORPH_MS, moving, incoming, outgoing: [...old.values()], prev, paint: prevPaint, prevFocus };
    requestDraw();
  }
  function drawMorph(ctx, k) {
    const m = morph;
    const t = Math.min(1, (performance.now() - m.start) / m.ms);
    const e = (1 - Math.cos(Math.PI * t)) / 2;
    const { cx, cy } = L;
    const GREY = 'rgba(206,210,217,0.09)';
    const col = (pt, nd) => (nd.inPhase ? pt.tone[nd.sec][nd.tone] : GREY);
    const dot = (x, y, r, color, alpha) => {
      if (alpha < 0.004) return;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    };
    const out = 1 - Math.min(1, e * 1.8), inn = Math.max(0, (e - 0.45) / 0.55);
    for (const nd of m.outgoing) dot(nd.x, nd.y, nd.dot / k, col(m.paint, nd), out);
    for (const nd of m.incoming) dot(nd.x, nd.y, nd.dot / k, col(paint, nd), inn);
    for (const mv of m.moving) {
      const ang = mv.a0 + (mv.a1 - mv.a0) * e, r = mv.r0 + (mv.r1 - mv.r0) * e;
      const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
      const rad = (mv.o.dot + (mv.nd.dot - mv.o.dot) * e) / k;
      dot(x, y, rad, col(m.paint, mv.o), 1 - e);
      dot(x, y, rad, col(paint, mv.nd), e);
    }
    ctx.globalAlpha = 1;
    // labels hand over without overlapping: the old ones are gone
    // before the new ones start to show
    const lout = 1 - Math.min(1, e * 2.5), lin = Math.max(0, (e - 0.55) / 0.45);
    drawLabels(ctx, m.prev, m.prevFocus, lout, false);
    drawLabels(ctx, L, focus, lin, true);
    if (t >= 1) { morph = null; linksIn = performance.now(); }
    requestDraw();
  }
  backBtn.addEventListener('click', () => setFocus(null));

  const fmtDay = (d) => new Date(`${d}T12:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  function setHub() {
    const ph = phase && phaseInfo(phase);
    if (focus) {
      // an opened topic: its name, how many you've solved there, how strong you are
      const v = strengthIn(null, focus);
      root.querySelector('.growth-goal').textContent = ph ? `${topicLabel(focus)} · ${ph.name}` : topicLabel(focus);
      root.querySelector('.growth-done').textContent = ph ? L.nodes.reduce((n, nd) => n + (nd.inPhase ? 1 : 0), 0) : L.nodes.length;
      root.querySelector('.growth-target').textContent = '';
      root.querySelector('.growth-pace').textContent = v
        ? `${Math.round(v.p * 100)}% on a typical Medium${v.sure ? '' : ' (rough guess)'}`
        : 'problems solved';
      return;
    }
    if (ph) {
      root.querySelector('.growth-goal').textContent = ph.name;
      root.querySelector('.growth-done').textContent = ph.count;
      root.querySelector('.growth-target').textContent = '';
      root.querySelector('.growth-pace').textContent = ph.star ? 'to come back to'
        : !ph.from ? 'outside any phase'
        : ph.to ? `${fmtDay(ph.from)} – ${fmtDay(ph.to)}` : `since ${fmtDay(ph.from)}`;
      return;
    }
    if (isIcpc()) {
      root.querySelector('.growth-goal').textContent = 'ICPC';
      root.querySelector('.growth-done').textContent = view.progress.done;
      root.querySelector('.growth-target').textContent = ` / ${view.progress.target}`;
      root.querySelector('.growth-pace').textContent = 'units done';
      return;
    }
    const g = view.goal, p = view.progress;
    root.querySelector('.growth-goal').textContent = g ? g.name : 'All practice';
    root.querySelector('.growth-done').textContent = p.done;
    root.querySelector('.growth-target').textContent = g ? ` / ${p.target}` : '';
    let pace = g ? `${Math.round(p.pct * 100)}%` : 'problems solved';
    if (g && p.daysLeft != null) {
      pace += p.remaining === 0 ? ' · done'
        : p.daysLeft === 0 ? ' · due today'
        : ` · ${p.perDay < 1 ? `1 every ${Math.round(1 / p.perDay)}d` : `${p.perDay.toFixed(1)}/day`}`;
    }
    root.querySelector('.growth-pace').textContent = pace;
  }

  // ------------------------------------------------------------ phases ----
  function renderPhases() {
    const list = view?.phases || [];
    phaseBar.textContent = '';
    phaseBar.hidden = !list.some(p => p.id !== 'unstructured') && !starCount();
    if (phaseBar.hidden) return;
    // counts are for what's on screen: an opened topic counts only its own
    const probs = focus ? view.problems.filter(p => topicOfProblem(p) === focus) : view.problems;
    const countIn = (id) => probs.reduce((n, p) => n + ((p.phases || [p.phase]).includes(id) ? 1 : 0), 0);
    const stars = probs.reduce((n, p) => n + (p.starred ? 1 : 0), 0);
    const tab = (id, name, count) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(phase === id));
      b.className = phase === id ? 'on' : '';
      const n = document.createElement('span'); n.textContent = name;
      const c = document.createElement('span'); c.className = 'phase-count'; c.textContent = count;
      b.append(n, c);
      b.addEventListener('click', () => setPhase(phase === id || id == null ? null : id));
      phaseBar.appendChild(b);
    };
    tab(null, 'All', probs.length);
    if (stars || phase === STAR) tab(STAR, '★ Starred', stars);
    // empty phases (nothing solved then, or nothing on this goal) stay out of the way
    if (list.some(p => p.id !== 'unstructured')) {
      for (const p of list) { const c = focus ? countIn(p.id) : p.count; if (c || phase === p.id) tab(p.id, p.name, c); }
    }
  }
  function setPhase(id) {
    const between = !!(phase && id);
    phase = id;
    try { if (id) localStorage.setItem('lcanki.phase', id); else localStorage.removeItem('lcanki.phase'); } catch (e) { /* fine */ }
    paint = buildPaint(L, phase);
    clearHover();
    setHub();
    renderPhases();
    startTransition(between ? BETWEEN_MS : FROM_ALL_MS);
  }

  // ---------------------------------------------------------- zoom / pan ----
  function clampPan() {
    const cxS = tx + L.cx * s, cyS = ty + L.cy * s;
    if (cxS < 0) tx -= cxS; else if (cxS > W) tx -= cxS - W;
    if (cyS < 0) ty -= cyS; else if (cyS > H) ty -= cyS - H;
  }
  function setZoomed() {
    zoomUi.hidden = s === 1;
    canvas.style.cursor = s > 1 ? 'grab' : 'default';
  }
  function zoomAt(mx, my, factor) {
    if (!L) return;
    let ns = Math.min(MAX_S, Math.max(MIN_S, s * factor));
    if (ns < 1.03) ns = 1;                     // snap home: rounding never leaves it at 1.0004×
    if (ns === s) return;
    tx = mx - (mx - tx) * (ns / s);
    ty = my - (my - ty) * (ns / s);
    s = ns;
    if (s === 1) { tx = 0; ty = 0; }
    clampPan();
    setZoomed();
    clearHover();
    closeSuggest();
    placeHub();
    requestDraw();
  }
  function resetView() { s = 1; tx = 0; ty = 0; setZoomed(); placeHub(); requestDraw(); }

  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;     // plain scroll scrolls the page
    e.preventDefault();
    const [mx, my] = local(e);
    const d = Math.max(-50, Math.min(50, e.deltaY));
    zoomAt(mx, my, Math.exp(-d * 0.01));
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { const [mx, my] = local(e); if (morph || labelAt(mx, my)) return; zoomAt(mx, my, 2); });
  zoomUi.addEventListener('click', (e) => {
    const z = e.target.closest('button')?.dataset.z;
    if (z === 'reset') resetView();
    else if (z) zoomAt(W / 2, H / 2, z === 'in' ? 1.6 : 1 / 1.6);
  });

  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (s === 1) return;
    drag = { x: e.clientX, y: e.clientY, tx, ty, moved: false };
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointerup', () => {
    if (drag) canvas.style.cursor = 'grab';
    setTimeout(() => { drag = null; }, 0);       // let the click handler see drag.moved
  });

  // Hover must never outlive the pointer. pointerleave alone misses the
  // cases that left a stale card on screen: scrolling the page under a still
  // cursor, leaving the window, switching tabs.
  function clearHover() {
    tip.hidden = true;
    if (hover || hoverLabel || hoverUnit) { hover = null; hoverLabel = null; hoverUnit = null; requestDraw(); }
    if (!drag) canvas.style.cursor = s > 1 ? 'grab' : 'default';
  }
  canvas.addEventListener('pointerleave', () => { if (!drag) clearHover(); });
  canvas.addEventListener('pointercancel', clearHover);
  addEventListener('scroll', clearHover, { passive: true });
  addEventListener('blur', clearHover);
  document.addEventListener('visibilitychange', clearHover);
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) clearHover(); });   // left the window
  document.addEventListener('pointermove', (e) => { if (hover && e.target !== canvas && !drag) clearHover(); }, { passive: true });

  function nodeAt(mx, my) {
    const x = (mx - tx) / s, y = (my - ty) / s;
    // the dot itself plus a few pixels: anything looser keeps a card up
    // while you're plainly between dots
    const k = Math.sqrt(s);
    let best = null, bd = Infinity;
    for (const nd of L.nodes) {
      if (!nd.inPhase) continue;                 // faded problems don't pop up
      const d = Math.hypot(nd.x - x, nd.y - y);
      if (d <= nd.dot / k + 4 / s && d < bd) { bd = d; best = nd; }
    }
    return best;
  }
  canvas.addEventListener('pointermove', (e) => {
    if (!L || morph) return;
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      tx = drag.tx + dx; ty = drag.ty + dy;
      clampPan(); placeHub(); requestDraw();
      tip.hidden = true;
      return;
    }
    const [mx, my] = local(e);
    const un = unitAt(mx, my);
    if (un !== hoverUnit) { hoverUnit = un; requestDraw(); }
    if (un) {
      if (hover) { hover = null; requestDraw(); }
      showUnitTip(un);
      canvas.style.cursor = un.state === 'next' ? 'default' : 'pointer';
      return;
    }
    const lb = labelAt(mx, my);
    if ((lb?.sec.topic ?? null) !== hoverLabel) { hoverLabel = lb?.sec.topic ?? null; requestDraw(); }
    if (lb) {
      if (hover) { hover = null; requestDraw(); }
      showLabelTip(lb);
      canvas.style.cursor = 'pointer';
      return;
    }
    const nd = nodeAt(mx, my);
    if (nd !== hover) { hover = nd; requestDraw(); }
    canvas.style.cursor = nd ? 'pointer' : s > 1 ? 'grab' : 'default';
    if (!nd) { tip.hidden = true; return; }
    showTip(nd);
  });
  function labelAt(mx, my) {
    return labelBoxes.find(b => mx >= b.x0 && mx <= b.x1 && my >= b.y0 && my <= b.y1) || null;
  }
  canvas.addEventListener('click', (e) => {
    if (drag?.moved || morph) return;
    const [mx, my] = local(e);
    const un = unitAt(mx, my);
    if (un) {
      if (un.state === 'next') return;
      if (sugState?.unit === un.key) closeSuggest(); else openUnitSuggest(un);
      return;
    }
    const lb = labelAt(mx, my);
    if (lb && isIcpc()) {
      // no subtopics here: the topic's label suggests from the unit you'd do next in it
      const inTopic = (tree?.nodes || []).filter(u => u.topic === lb.sec.topic);
      const u = inTopic.find(x => x.state === 'now') || inTopic.find(x => x.state === 'open') || inTopic.find(x => x.state === 'done');
      if (u) { if (sugState?.unit === u.key) closeSuggest(); else openUnitSuggest(u); }
      return;
    }
    if (lb) {
      if (!focus) { setFocus(lb.sec.topic); return; }                      // open the topic
      if (sugState?.sub === lb.sec.topic) closeSuggest(); else openSuggest(lb);   // a problem to try there
      return;
    }
    if (sugState) { closeSuggest(); return; }
    if (hover && onOpen) onOpen(hover);
  });

  // ---------------------------------------------- subtopic suggestions ----
  // In an opened topic, click a subtopic's label: a suggested next problem
  // there, from the recommender (goal-aware). "another" steps through its top few.
  async function openSuggest(box) {
    const topic = focus, sub = box.sec.topic;
    sugState = { topic, sub, label: box.sec.label, box, recs: null, i: 0 };
    tip.hidden = true;                               // the label's hover card would sit under it
    renderSuggest();
    requestDraw();
    let recs = [];
    try { recs = (await onTopic?.(topic, sub)) || []; } catch (e) { recs = []; }
    if (sugState?.topic !== topic || sugState?.sub !== sub) return;   // closed or switched meanwhile
    sugState.recs = recs;
    renderSuggest();
  }
  function closeSuggest() {
    if (!sugState) return;
    sugState = null;
    sug.hidden = true;
    requestDraw();
  }
  function renderSuggest() {
    const st = sugState;
    sug.textContent = '';
    const head = document.createElement('div');
    head.className = 'sug-head';
    head.textContent = `${st.label} · next up`;
    sug.appendChild(head);
    const rec = st.recs?.[st.i];
    if (!st.recs) {
      const p = document.createElement('div'); p.className = 'sug-meta'; p.textContent = 'finding one…'; sug.appendChild(p);
    } else if (!rec) {
      const p = document.createElement('div'); p.className = 'sug-meta'; p.textContent = 'Nothing left to suggest here.'; sug.appendChild(p);
    } else {
      const a = document.createElement('a');
      a.className = 'sug-title';
      a.href = rec.href || rec.url;
      a.textContent = rec.title;
      a.addEventListener('click', (e) => { if (onOpenSuggestion) { e.preventDefault(); onOpenSuggestion(rec); } });
      const meta = document.createElement('div');
      meta.className = 'sug-meta';
      meta.textContent = [rec.difficulty, rec.p != null ? `${Math.round(rec.p * 100)}% you'd solve it` : null].filter(Boolean).join(' · ');
      sug.append(a, meta);
      if (rec.reason) {
        const why = document.createElement('div'); why.className = 'sug-why'; why.textContent = rec.reason; sug.appendChild(why);
      }
      if (st.recs.length > 1) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'sug-more';
        more.textContent = 'another';
        more.addEventListener('click', () => { st.i = (st.i + 1) % st.recs.length; renderSuggest(); });
        sug.appendChild(more);
      }
    }
    sug.hidden = false;
    // beside the label, kept inside the stage
    const off = (stage.clientWidth - W) / 2, b = st.box;
    const sw = sug.offsetWidth || 240, sh = sug.offsetHeight || 90;
    let x = off + (b.x0 + b.x1) / 2 - sw / 2, y = b.y1 + 8;
    if (y + sh > H) y = b.y0 - sh - 8;
    x = Math.max(8, Math.min(stage.clientWidth - sw - 8, x));
    sug.style.left = `${x}px`;
    sug.style.top = `${Math.max(8, y)}px`;
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (sugState) closeSuggest();
    else if (focus) setFocus(null);                  // back to every topic
  });
  document.addEventListener('pointerdown', (e) => {
    if (sugState && !sug.contains(e.target) && e.target !== canvas) closeSuggest();
  });

  // Hovering an arc's label: how many you've solved there and how strong you are.
  function showLabelTip(box) {
    if (isIcpc()) { showIcpcLabelTip(box); return; }
    const sec = box.sec, v = strengthIn(focus, sec.topic);
    tip.textContent = '';
    const head = document.createElement('div');
    head.className = 'tip-head';
    const sw = document.createElement('i');
    sw.className = 'tip-dot';
    sw.style.background = paint.tone[sec.topic]?.recent || COLORS.hi;
    const b = document.createElement('b');
    b.textContent = focus ? `${topicLabel(focus)} › ${sec.label}` : sec.label;
    head.append(sw, b);
    const meta = document.createElement('div');
    meta.className = 'tip-meta';
    meta.textContent = `${phase ? `${sec.inCount} of ${sec.count}` : sec.count} solved here`;
    tip.append(head, meta);
    const str = document.createElement('div');
    str.className = 'tip-from';
    str.textContent = !v ? 'no strength yet'
      : v.sure ? `${Math.round(v.p * 100)}% chance on a typical Medium · from ${v.n} you've tried`
      : `about ${Math.round(v.p * 100)}% on a typical Medium · a rough guess, ${v.n ? `only ${v.n}` : 'none'} tried`;
    tip.appendChild(str);
    const rank = v?.sure && strengthRank(focus, sec.topic);
    if (rank) {
      const rk = document.createElement('div');
      rk.className = 'tip-from';
      rk.textContent = rank;
      tip.appendChild(rk);
    }
    const hint = document.createElement('div');
    hint.className = 'tip-also';
    hint.textContent = focus ? 'click for a problem to try' : 'click to see its subtopics';
    tip.appendChild(hint);
    tip.hidden = false;
    const off = (stage.clientWidth - W) / 2;
    const tw = tip.offsetWidth || 220, th = tip.offsetHeight || 70;
    let x = off + (box.x0 + box.x1) / 2 - tw / 2, y = box.y1 + 6;
    if (y + th > H) y = box.y0 - th - 6;
    tip.style.left = `${Math.max(8, Math.min(stage.clientWidth - tw - 8, x))}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function showIcpcLabelTip(box) {
    const sec = box.sec;
    tip.textContent = '';
    const head = document.createElement('div');
    head.className = 'tip-head';
    const sw = document.createElement('i');
    sw.className = 'tip-dot';
    sw.style.background = paint.tone[sec.topic]?.recent || COLORS.hi;
    const b = document.createElement('b');
    b.textContent = sec.label;
    head.append(sw, b);
    const meta = document.createElement('div');
    meta.className = 'tip-meta';
    meta.textContent = `${sec.count} solved here`;
    tip.append(head, meta);
    const units = (view.units || []).filter(u => u.topic === sec.topic);
    if (units.length) {
      const list = document.createElement('div');
      list.className = 'tip-from';
      list.textContent = units.map(u => `${u.label}${u.done ? ' ✓' : (view.current || []).includes(u.key) ? ' (now)' : ''}`).join(' · ');
      tip.appendChild(list);
      const hint = document.createElement('div');
      hint.className = 'tip-also';
      hint.textContent = 'click for a problem to try';
      tip.appendChild(hint);
    }
    tip.hidden = false;
    const off = (stage.clientWidth - W) / 2;
    const tw = tip.offsetWidth || 220, th = tip.offsetHeight || 70;
    let x = off + (box.x0 + box.x1) / 2 - tw / 2, y = box.y1 + 6;
    if (y + th > H) y = box.y0 - th - 6;
    tip.style.left = `${Math.max(8, Math.min(stage.clientWidth - tw - 8, x))}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function showTip(nd) {
    const when = nd.undated ? 'on NeetCode'
      : new Date(nd.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    tip.textContent = '';
    const head = document.createElement('div');
    head.className = 'tip-head';
    const sw = document.createElement('i');
    sw.className = 'tip-dot';
    sw.style.background = paint.tone[nd.sec]?.recent || COLORS.hi;
    const b = document.createElement('b');
    b.textContent = nd.starred ? `${nd.title} ★` : nd.title;
    head.append(sw, b);
    const meta = document.createElement('div');
    meta.className = 'tip-meta';
    const due = nd.due != null && nd.due <= Date.now();
    const ph = view?.phases?.some(p => p.id !== 'unstructured')
      ? (nd.phases || [nd.phase]).map(id => phaseInfo(id)?.name).filter(Boolean).join(', ') || null
      : null;
    const diff = isIcpc() ? `${nd.site === 'codeforces' ? 'Codeforces' : 'LeetCode'} ${nd.rating}` : nd.difficulty;
    meta.textContent = [diff, secLabel(nd.sec), when, ph, due ? 'due' : null].filter(Boolean).join(' · ');
    tip.append(head, meta);
    if (nd.parentTitle) {
      const from = document.createElement('div');
      from.className = 'tip-from';
      from.textContent = `↳ ${nd.parentTitle}`;
      const why = document.createElement('span');
      why.textContent = ` · ${{ similar: 'similar', pattern: 'same pattern', topics: 'shared topics', topic: 'same topic' }[nd.via]}`;
      from.appendChild(why);
      tip.appendChild(from);
    }
    if (nd.alsoIn?.length) {
      const also = document.createElement('div');
      also.className = 'tip-also';
      also.textContent = `also ${nd.alsoIn.map(secLabel).join(', ')}`;
      tip.appendChild(also);
    }
    tip.hidden = false;
    const off = (stage.clientWidth - W) / 2;
    const ax = off + nd.x * s + tx, ay = nd.y * s + ty;
    const tw = tip.offsetWidth || 220, th = tip.offsetHeight || 70;
    tip.style.left = `${ax + 14 + tw > off + W ? ax - 14 - tw : ax + 14}px`;
    tip.style.top = `${ay - th - 12 < 0 ? ay + 14 : ay - th - 12}px`;
  }

  let rt = 0;
  addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { resize(); relayout(); clearHover(); resetView(); }, 120);
  });

  // Size and draw right away, so a slow or failed load never leaves the
  // browser's default 300×150 canvas on screen.
  resize();
  relayout();
  placeHub();
  draw();

  return {
    /** Show a load failure in the hub instead of a misleading "0". */
    fail(msg) {
      root.querySelector('.growth-done').textContent = '—';
      root.querySelector('.growth-pace').textContent = `couldn’t load: ${msg}`;
    },
    /** Re-read theme colours and redraw in place. */
    retheme() { readColors(); requestDraw(); },
    update(v) {
      const sameGoal = view && v.goal?.id === view.goal?.id && (v.mode || null) === (view.mode || null);
      view = v;
      if (v.mode === 'icpc') focus = null;
      if (phase && !phaseInfo(phase)) phase = null;   // that phase was deleted, or no longer has anything
      if (focus && !v.problems.some(p => topicOfProblem(p) === focus)) focus = null;
      backBtn.hidden = !focus;
      if (sugState && !sameGoal) closeSuggest();
      readColors();
      resize();
      relayout();
      clearHover();
      if (!sameGoal) { s = 1; tx = 0; ty = 0; setZoomed(); }
      placeHub();
      setHub();
      renderPhases();
      draw();
    },
  };
}
