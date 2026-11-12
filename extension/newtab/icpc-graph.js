// The ICPC graph: the curriculum drawn the way the practice ring is.
//
//   oval       the count in the middle, topics as arcs around the outside
//              (labelled, like the ring's); it fills the page's width, like
//              the practice ring. No rings are drawn: distance from the
//              middle is depth (basics inside), and the units say so themselves
//   nodes      the curriculum's units: each in its topic's arc, on the ring
//              for how many units it builds on (basics inside, the hardest
//              outside), linked to the units it builds on
//   branches   every problem you solve toward a unit is a small dot fanning
//              out from it, away from the middle, linked to the solve nearest
//              it, coloured by topic and brighter when recent: each unit
//              grows a little plume as you work on it
//   web        a problem that uses several techniques links its dot to every
//              other unit it counts toward, bowing through the middle like
//              the ring's cross-topic links: varied practice makes a dense web
//   fog        units you can't start yet are faint specks, so you see the
//              shape of what's ahead; the ones opening next are dotted
//
// Only dots that are new since you last looked pop in (quickly); the rest
// is drawn at once. Pure layout (graphLayout) plus a canvas renderer
// (mountGraph); tested in tests/icpc-graph.test.js.

const TAU = Math.PI * 2;
const DOT = 2.3, STEP = 3.5;                      // bloom dot radius, spiral spacing (scaled up on big pages)
const DAY = 864e5;

/** How many units each unit builds on, in the longest chain (0 for the root). */
export function depths(units) {
  const by = Object.fromEntries(units.map(u => [u.key, u])), d = {};
  const f = (u) => (d[u.key] ??= u.after.length ? 1 + Math.max(...u.after.map(k => (by[k] ? f(by[k]) : 0))) : 0);
  units.forEach(f);
  return d;
}

const FAN = 1.15;                                 // how wide a unit's branches fan out (radians each side)
/** How far a unit's branches reach for n solves. */
export const bloomRadius = (n, k = 1) => (n ? (DOT + 4 + STEP * 1.35 * Math.sqrt(n)) * k * 1.15 : 0);
/** A fixed number in [0, 1) for a string (the same problem always lands in the same spot). */
export function jitter(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

/**
 * Pure layout.
 * units: [{ key, topic, after, band, solved?: [{ slug, t, ... }] }]   topics: [{ key, label, hue }]
 * statusOf(unit) → 'done' | 'now' | 'open' | 'next' | 'locked'
 * The circle is stretched to an oval that fills the page: radii are worked out
 * on a unit circle (rings, hub: fractions of it) and scaled by rx, ry.
 * → { cx, cy, rx, ry, k (dot scale), r0, rings: [fraction], sectors: [{ key, label, hue, start, span, mid, done, total }],
 *     nodes: [{ key, unit, status, hue, x, y, ang, r, bloom, dots: [{ x, y, slug, t, ... }] }], links: [{ a, b, faint }] }
 */
export function graphLayout(units, topics, statusOf, { width, height, now = Date.now() } = {}) {
  const cx = width / 2, cy = height / 2;
  const rx = width / 2 - 120, ry = height / 2 - 46;     // room outside for the arc labels
  const R = 1;
  const r0 = Math.max(64 / ry, 0.2);                     // the middle, for the count
  const scale = Math.min(1.6, Math.max(1, Math.sqrt(rx * ry) / 300));   // bigger page, bigger dots
  const list = units.filter(u => !u.drill);
  const d = depths(list);
  const maxD = Math.max(1, ...list.map(u => d[u.key]));
  // ring k's radius: each depth gets room in proportion to how many units it
  // holds (the inner rings hold the most), equal area per unit
  const rings = [];
  let cum = 0;
  const N = list.length;
  for (let k = 0; k <= maxD; k++) {
    const nk = list.filter(u => d[u.key] === k).length;
    const r2 = (f) => Math.sqrt(r0 * r0 + (R * R - r0 * r0) * f);
    rings.push((r2(cum / N) + r2((cum + nk) / N)) / 2);
    cum += nk;
  }

  // arcs: each topic a slice sized by its units, in the curriculum's topic order
  const GAP = 0.05;
  const order = topics.filter(t => list.some(u => u.topic === t.key));
  const usable = TAU - GAP * order.length;
  let a = -Math.PI / 2 + GAP / 2;
  const sectors = order.map(t => {
    const mine = list.filter(u => u.topic === t.key);
    const span = usable * mine.length / list.length;
    const sec = { key: t.key, label: t.label, hue: t.hue, start: a, span, mid: a + span / 2,
                  done: mine.filter(u => statusOf(u) === 'done').length, total: mine.length };
    a += span + GAP;
    return sec;
  });

  // each solved problem lives in one unit, the one whose band is centred
  // nearest its rating; the other units it counts toward get a link instead
  const homeOf = new Map();                              // slug -> unit key
  const usedBy = new Map();                              // slug -> [unit keys]
  for (const u of list) {
    for (const s of u.solved || []) {
      (usedBy.get(s.slug) || usedBy.set(s.slug, []).get(s.slug)).push(u.key);
      const cur = homeOf.get(s.slug);
      const fit = (x) => Math.abs((x.band[0] + x.band[1]) / 2 - (s.rating ?? (x.band[0] + x.band[1]) / 2));
      if (!cur || fit(u) < fit(list.find(x => x.key === cur))) homeOf.set(s.slug, u.key);
    }
  }
  const homeSolved = (u) => (u.solved || []).filter(s => homeOf.get(s.slug) === u.key);

  // nodes: on their depth's ring, spread across their topic's arc
  const nodes = [];
  for (const sec of sectors) {
    const mine = list.filter(u => u.topic === sec.key);
    const layers = {};
    for (const u of mine) (layers[d[u.key]] ??= []).push(u);
    for (const [k, us] of Object.entries(layers)) {
      us.sort((p, q) => p.band[0] - q.band[0] || (p.key < q.key ? -1 : 1));
      us.forEach((u, i) => {
        // a small sway between rings keeps the circle from looking ruled
        const sway = (Number(k) % 2 ? 0.18 : -0.18) * sec.span / Math.max(2, us.length + 1);
        const ang = sec.start + sec.span * (i + 0.5) / us.length + sway;
        const rn = rings[Number(k)];
        const status = statusOf(u);
        const solved = homeSolved(u);
        nodes.push({ key: u.key, unit: u, status, hue: sec.hue, ang, rn, depth: Number(k),
                     x: cx + Math.cos(ang) * rn * rx, y: cy + Math.sin(ang) * rn * ry,
                     bloom: bloomRadius(solved.length, scale), dots: [] });
      });
    }
  }

  // nudge apart blooms that would touch, a few gentle rounds, each node
  // pulled back toward its own spot so the rings still read
  const home = nodes.map(n => [n.x, n.y]);
  for (let it = 0; it < 24; it++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const p = nodes[i], q = nodes[j];
        const need = Math.max(p.bloom, 7) + Math.max(q.bloom, 7) + 12;
        const dx = q.x - p.x, dy = q.y - p.y, dist = Math.hypot(dx, dy) || 0.01;
        if (dist >= need) continue;
        const push = (need - dist) / 2 * 0.5, ux = dx / dist, uy = dy / dist;
        p.x -= ux * push; p.y -= uy * push; q.x += ux * push; q.y += uy * push;
      }
    }
    nodes.forEach((n, i) => { n.x += (home[i][0] - n.x) * 0.12; n.y += (home[i][1] - n.y) * 0.12; });
  }

  // branches: each solve is a dot fanning out from its unit, away from the
  // middle, linked to the solve nearest it (or the unit), like the practice
  // ring's "built on" links. A small, fixed jitter per problem keeps it from
  // packing into rows.
  for (const n of nodes) {
    const solved = homeSolved(n.unit);
    const out = Math.atan2(n.y - cy, n.x - cx);
    const pts = [{ x: n.x, y: n.y }];
    solved.forEach((s, k) => {
      const j1 = jitter(s.slug), j2 = jitter(`${s.slug}~`);
      const frac = ((k * 0.6180339887) % 1) * 2 - 1;          // across the fan, evenly but not in rows
      const aa = out + frac * FAN + (j1 - 0.5) * 0.4;
      const rr = (DOT + 4 + STEP * 1.35 * Math.sqrt(k + 1)) * scale * (0.85 + 0.3 * j2);
      const x = n.x + Math.cos(aa) * rr, y = n.y + Math.sin(aa) * rr;
      let p = pts[0], pd = Infinity;
      for (const q of pts) { const dd = (q.x - x) ** 2 + (q.y - y) ** 2; if (dd < pd) { pd = dd; p = q; } }
      pts.push({ x, y });
      const age = now - (s.t || 0);
      n.dots.push({ ...s, x, y, px: p.x, py: p.y,
                    tone: !s.t ? 'old' : age < DAY ? 'today' : age < 7 * DAY ? 'recent' : age < 60 * DAY ? 'mid' : 'old' });
    });
  }

  // links: into every unit you can see, from what it builds on
  const at = Object.fromEntries(nodes.map(n => [n.key, n]));
  const links = [];
  for (const n of nodes) {
    if (n.status === 'locked') continue;
    for (const k of n.unit.after) if (at[k]) links.push({ a: at[k], b: n, faint: n.status === 'next', across: at[k].unit.topic !== n.unit.topic });
  }
  // the web: a problem that uses several techniques links its dot to each
  // other unit it counts toward (DP on trees: DP to trees)
  const web = [];
  for (const n of nodes) {
    for (const dt of n.dots) {
      for (const key of usedBy.get(dt.slug) || []) {
        if (key !== n.key && at[key]) web.push({ dot: dt, from: n, to: at[key], across: at[key].unit.topic !== n.unit.topic });
      }
    }
  }
  return { cx, cy, rx, ry, k: scale, R, r0, rings, sectors, nodes, links, web };
}

// ---------------------------------------------------------------- canvas ----
const hsla = (h, s, l, a) => `hsla(${h}, ${s}%, ${l}%, ${a})`;
const TONE = { old: [58, 0.6], mid: [64, 0.75], recent: [70, 0.9], today: [78, 1] };
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function linkPath(path, L, a, b) {
  // a gentle curve, bowed a little toward the middle, like the ring's links;
  // a link between far-apart units bows less, so it doesn't cut across the centre
  const ma = Math.atan2(Math.sin(a.ang) + Math.sin(b.ang), Math.cos(a.ang) + Math.cos(b.ang));
  let gap = Math.abs(a.ang - b.ang) % TAU; if (gap > Math.PI) gap = TAU - gap;
  const mr = Math.min(a.rn, b.rn) * (gap > 1.2 ? 1.02 : 0.92);
  path.moveTo(a.x, a.y);
  path.quadraticCurveTo(L.cx + Math.cos(ma) * mr * L.rx, L.cy + Math.sin(ma) * mr * L.ry, b.x, b.y);
}

// widest it gets: about the readable column under it (Today, the streak, first try)
const MAX_W = 1000;

/** Mount the graph. Returns { update({ units, current, topics, statusOf, done, total, week }), refresh() }. */
export function mountGraph(root, { onUnit, onOpen, fitAbove } = {}) {
  root.innerHTML = `
    <div class="map-stage">
      <canvas class="map-canvas"></canvas>
      <div class="map-hub"><b class="map-done">0</b><span class="map-total"></span><span class="map-week"></span></div>
      <div class="map-tip" hidden></div>
      <div class="map-picks" hidden></div>
    </div>`;
  const stage = root.querySelector('.map-stage');
  const canvas = root.querySelector('.map-canvas');
  const tip = root.querySelector('.map-tip');
  const picks = root.querySelector('.map-picks');
  let data = null, L = null, W = 0, H = 0, dpr = 1, hover = null, popIn = null;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SEEN = 'lcanki.graphSeen';               // the solves already drawn last time
  let seen = null;
  try { seen = new Set(JSON.parse(localStorage.getItem(SEEN) || 'null') || []); } catch (e) { seen = null; }

  function size() {
    // The window height left once what has to stay on screen under the graph
    // (fitAbove(): where it ends, in viewport px, e.g. Today's first rows) is
    // measured where it really ends, so long titles that wrap, a short window
    // or browser zoom can't push it below the fold. Its distance from the
    // graph's bottom doesn't depend on the graph's height. Wide and flat: up
    // to MAX_W (about the columns under it), never flatter than 0.3. Only
    // called while it's on screen (update() waits otherwise), so the width is
    // the page's, not a guess.
    const r = stage.getBoundingClientRect();
    const end = fitAbove?.();
    const below = end ? Math.max(0, end - r.bottom) + 16 : 220;
    H = Math.round(Math.max(240, Math.min(innerHeight - (r.top + scrollY) - below, innerHeight * 0.6, 900)));
    W = Math.round(Math.min(stage.clientWidth, MAX_W, H / 0.3));
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    stage.style.height = `${H}px`;
  }


  function draw(t = performance.now()) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!L) return;

    // the web: problems that use several techniques, linking their units;
    // curves bow through the middle like the practice ring's cross-topic
    // links, so mixed practice reads as a dense web. A hovered unit's light up.
    const webAll = new Path2D(), webOn = new Path2D();
    for (const w of L.web) {
      const on = hover?.node && (w.from === hover.node || w.to === hover.node);
      const p = on ? webOn : webAll;
      const bow = w.across ? 0.35 : 0.8;                 // across topics: through the middle
      const ma = Math.atan2(Math.sin(w.from.ang) + Math.sin(w.to.ang), Math.cos(w.from.ang) + Math.cos(w.to.ang));
      const mr = Math.min(w.from.rn, w.to.rn) * bow;
      p.moveTo(w.dot.x, w.dot.y);
      p.quadraticCurveTo(L.cx + Math.cos(ma) * mr * L.rx, L.cy + Math.sin(ma) * mr * L.ry, w.to.x, w.to.y);
    }
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = 'rgba(206,210,217,0.075)';
    ctx.stroke(webAll);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(235,238,242,0.5)';
    ctx.stroke(webOn);

    // links: within a topic clearly, across topics faintly
    const solid = new Path2D(), across = new Path2D(), faint = new Path2D(), lit = new Path2D();
    for (const l of L.links) {
      const on = hover?.node && (l.a === hover.node || l.b === hover.node);
      linkPath(on ? lit : l.faint ? faint : l.across ? across : solid, L, l.a, l.b);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(206,210,217,0.24)'; ctx.stroke(solid);
    ctx.strokeStyle = 'rgba(206,210,217,0.1)'; ctx.stroke(across);
    ctx.save(); ctx.setLineDash([1.5, 4]); ctx.strokeStyle = 'rgba(206,210,217,0.16)'; ctx.stroke(faint); ctx.restore();
    ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(235,238,242,0.85)'; ctx.stroke(lit);

    // branches: each solve's thin link back toward its unit, in the unit's colour
    const k = popIn ? Math.min(1, (t - popIn.start) / popIn.ms) : 1;
    const ease = 1 - (1 - k) ** 3;
    ctx.lineWidth = 0.8;
    for (const n of L.nodes) {
      if (!n.dots.length) continue;
      const p = new Path2D();
      for (const dt of n.dots) {
        const f = popIn?.fresh.has(dt.slug + '|' + n.key) ? ease : 1;
        p.moveTo(dt.px, dt.py);
        p.lineTo(dt.px + (dt.x - dt.px) * f, dt.py + (dt.y - dt.py) * f);
      }
      ctx.strokeStyle = hsla(n.hue, 40, 62, hover?.node === n ? 0.6 : 0.28);
      ctx.stroke(p);
    }
    // the solves: one fill per (topic, tone); new ones pop in
    for (const n of L.nodes) {
      if (!n.dots.length) continue;
      for (const tone of ['old', 'mid', 'recent', 'today']) {
        const [l, al] = TONE[tone];
        const p = new Path2D();
        let any = false;
        for (const dt of n.dots) {
          if (dt.tone !== tone) continue;
          const isNew = popIn?.fresh.has(dt.slug + '|' + n.key);
          const r = DOT * L.k * (isNew ? ease : 1);
          if (r < 0.2) continue;
          p.moveTo(dt.x + r, dt.y); p.arc(dt.x, dt.y, r, 0, TAU);
          any = true;
        }
        if (!any) continue;
        ctx.fillStyle = hsla(n.hue, 50, l, al);
        ctx.fill(p);
      }
    }

    // unit nodes
    for (const n of L.nodes) {
      const on = hover?.node === n;
      ctx.beginPath();
      if (n.status === 'locked') {
        ctx.arc(n.x, n.y, on ? 3 : 1.8, 0, TAU);
        ctx.fillStyle = `rgba(206,210,217,${on ? 0.5 : 0.22})`;
        ctx.fill();
        continue;
      }
      const r = n.status === 'now' ? 6 : n.status === 'next' ? 3.6 : 4.6;
      ctx.arc(n.x, n.y, on ? r + 1.5 : r, 0, TAU);
      if (n.status === 'done') {
        ctx.fillStyle = hsla(n.hue, 55, on ? 84 : 76, 1);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(23,24,27,0.9)';
        ctx.fill();
        ctx.lineWidth = n.status === 'now' ? 1.6 : 1.1;
        ctx.setLineDash(n.status === 'next' ? [1.5, 2.5] : []);
        ctx.strokeStyle = n.status === 'next' ? 'rgba(206,210,217,0.5)' : hsla(n.hue, 60, n.status === 'now' ? 80 : 68, 1);
        ctx.stroke();
        ctx.setLineDash([]);
        if (n.status === 'now') { ctx.beginPath(); ctx.arc(n.x, n.y, 1.8, 0, TAU); ctx.fillStyle = hsla(n.hue, 60, 80, 1); ctx.fill(); }
      }
    }

    // names: units you've done or can work on, just outside their bloom.
    // Placed in order of importance (yours now, then open, then done, then
    // the rest); one that would overlap a name already placed is left for
    // hover, so names never pile up.
    ctx.textBaseline = 'middle';
    const rank = { now: 0, open: 1, done: 2, next: 3, locked: 4 };
    const placed = [];
    // topic arcs' names around the outside, like the ring's (unit names keep clear of them)
    ctx.font = `12.5px ${FONT}`;
    for (const sec of L.sectors) {
      const x = L.cx + Math.cos(sec.mid) * (L.rx + 32), y = L.cy + Math.sin(sec.mid) * (L.ry + 26);
      const c = Math.cos(sec.mid);
      const align = Math.abs(c) < 0.3 ? 'center' : c > 0 ? 'left' : 'right';
      const txt = `${sec.label} ${sec.done}/${sec.total}`;
      const w = ctx.measureText(txt).width;
      // keep it on the canvas
      const xx = align === 'left' ? Math.min(x, W - 6 - w) : align === 'right' ? Math.max(x, w + 6) : Math.min(Math.max(x, w / 2 + 6), W - 6 - w / 2);
      const x0 = align === 'left' ? xx : align === 'right' ? xx - w : xx - w / 2;
      placed.push([x0 - 4, y - 9, x0 + w + 4, y + 9]);
      ctx.textAlign = align;
      ctx.fillStyle = 'rgba(206,210,217,0.5)';
      ctx.fillText(txt, xx, y);
    }
    const order = [...L.nodes].sort((p, q) => (hover?.node === q) - (hover?.node === p) || rank[p.status] - rank[q.status]);
    for (const n of order) {
      const on = hover?.node === n;
      if (!on && (n.status === 'locked' || n.status === 'next')) continue;
      const c = Math.cos(n.ang), s = Math.sin(n.ang);
      const off = Math.max(n.bloom, 6) + 7;
      const x = n.x + c * off, y = n.y + s * off;
      const align = Math.abs(c) < 0.35 ? 'center' : c > 0 ? 'left' : 'right';
      ctx.font = n.status === 'now' ? `600 12px ${FONT}` : `11.5px ${FONT}`;
      const txt = n.unit.short || n.unit.label;
      const yy = y + (Math.abs(c) < 0.35 ? s * 5 : 0);
      const w = ctx.measureText(txt).width;
      const x0 = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
      const box = [x0 - 3, yy - 8, x0 + w + 3, yy + 8];
      const clash = placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]));
      if (clash && !on && n.status !== 'now') continue;
      placed.push(box);
      ctx.textAlign = align;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(23,24,27,0.9)';
      ctx.strokeText(txt, x, yy);
      ctx.fillStyle = n.status === 'now' || on ? 'rgba(240,242,245,0.98)' : n.status === 'done' ? 'rgba(206,210,217,0.6)' : 'rgba(225,228,233,0.85)';
      ctx.fillText(txt, x, yy);
    }

    if (popIn && k < 1) requestAnimationFrame(draw);
    else popIn = null;
  }

  // what's under the pointer: a unit (its node or bloom) or one solved problem
  function hit(e) {
    if (!L) return null;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = Infinity;
    // a unit's own middle first (its node), then single dots, then the rest of its bloom
    for (const n of L.nodes) {
      const dd = Math.hypot(n.x - x, n.y - y);
      if (dd < 7 && dd < bd) { bd = dd; best = { node: n }; }
    }
    if (best) return best;
    for (const n of L.nodes) {
      for (const dt of n.dots) {
        const dd = Math.hypot(dt.x - x, dt.y - y);
        if (dd < DOT * L.k + 2.5 && dd < bd) { bd = dd; best = { node: n, dot: dt }; }
      }
    }
    if (best) return best;
    for (const n of L.nodes) {
      const dd = Math.hypot(n.x - x, n.y - y);
      if (dd < Math.max(9, n.bloom + 2) && dd < bd) { bd = dd; best = { node: n }; }
    }
    return best;
  }
  function showTip(h, e) {
    const n = h.node, u = n.unit, st = n.status;
    tip.textContent = '';
    const b = document.createElement('b');
    const line = document.createElement('div');
    const more = document.createElement('div'); more.className = 'map-tip-dim';
    if (h.dot) {
      b.textContent = h.dot.title || h.dot.slug;
      line.textContent = `${h.dot.site === 'codeforces' ? `Codeforces ${h.dot.rating}` : 'LeetCode'} · ${u.short || u.label}`;
      more.textContent = h.dot.t ? new Date(h.dot.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
    } else {
      b.textContent = u.label;
      const need = u.need ?? 5;
      line.textContent = st === 'done' ? `done · ${u.n} solved` : st === 'now' || st === 'open' ? `${Math.min(u.n || 0, need)} of ${need} solved${st === 'now' ? ' · you’re on this' : ''}` : st === 'next' ? 'opens next' : 'ahead';
      const after = u.after.map(k => data.units.find(x => x.key === k)).filter(x => x && !x.done).map(x => x.short || x.label);
      more.textContent = st === 'next' || st === 'locked' ? (after.length ? `after ${after.join(' and ')}` : '') : 'click for problems to try';
    }
    tip.append(b, line);
    if (more.textContent) tip.appendChild(more);
    tip.hidden = false;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const off = (stage.clientWidth - W) / 2;
    tip.style.left = `${Math.min(stage.clientWidth - tip.offsetWidth - 6, off + x + 14)}px`;
    tip.style.top = `${y - tip.offsetHeight - 12 < 0 ? y + 14 : y - tip.offsetHeight - 12}px`;
  }
  canvas.addEventListener('pointermove', (e) => {
    const h = hit(e);
    const changed = (h?.node || null) !== (hover?.node || null) || (h?.dot || null) !== (hover?.dot || null);
    hover = h;
    if (changed && !popIn) draw();
    if (!h) { tip.hidden = true; canvas.style.cursor = 'default'; return; }
    canvas.style.cursor = h.dot || (h.node.status !== 'locked' && h.node.status !== 'next') ? 'pointer' : 'default';
    showTip(h, e);
  });
  canvas.addEventListener('pointerleave', () => { hover = null; tip.hidden = true; if (!popIn) draw(); });
  canvas.addEventListener('click', async (e) => {
    const h = hit(e);
    if (!h) { picks.hidden = true; return; }
    if (h.dot) { if (onOpen && h.dot.url) onOpen({ url: h.dot.url, site: h.dot.site }); return; }
    const n = h.node;
    if (n.status === 'locked' || n.status === 'next' || !onUnit) return;
    tip.hidden = true;
    const r = canvas.getBoundingClientRect(), off = (stage.clientWidth - W) / 2;
    picks.style.left = `${Math.min(stage.clientWidth - 270, off + e.clientX - r.left + 10)}px`;
    picks.style.top = `${Math.min(H - 120, e.clientY - r.top + 10)}px`;
    picks.textContent = '';
    const head = document.createElement('div'); head.className = 'map-tip-dim'; head.textContent = `${n.unit.short || n.unit.label} · try`;
    const body = document.createElement('div'); body.textContent = 'finding some…';
    picks.append(head, body);
    picks.hidden = false;
    const recs = (await onUnit(n.key)) || [];
    body.textContent = '';
    for (const x of recs) {
      const a = document.createElement('a');
      a.href = x.href || x.url;
      a.textContent = x.today ? `${x.title} · today` : x.title;
      a.addEventListener('click', (ev) => { if (onOpen) { ev.preventDefault(); onOpen(x); } });
      body.appendChild(a);
    }
    if (!recs.length) body.textContent = 'nothing new to try here';
  });
  document.addEventListener('pointerdown', (e) => { if (!picks.hidden && !picks.contains(e.target) && e.target !== canvas) picks.hidden = true; });

  function render(animate) {
    size();
    L = graphLayout(data.units, data.topics, data.statusOf, { width: W, height: H });
    root.querySelector('.map-done').textContent = data.done;
    root.querySelector('.map-total').textContent = `of ${data.total} units`;
    root.querySelector('.map-week').textContent = data.week ? `${data.week} solved this week` : '';
    // pop in only what's new since last time (nothing the very first time: no long reveal)
    const all = new Set();
    for (const n of L.nodes) for (const dt of n.dots) all.add(dt.slug + '|' + n.key);
    const fresh = seen ? new Set([...all].filter(x => !seen.has(x))) : new Set();
    popIn = animate && !reduced && fresh.size ? { start: performance.now(), ms: 450, fresh } : null;
    seen = all;
    try { localStorage.setItem(SEEN, JSON.stringify([...all])); } catch (e) { /* fine */ }
    draw();
  }

  let rt = 0;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (data && stage.clientWidth) render(false); }, 150); });
  // drawn while hidden (the Path view not shown yet), it would have no width
  // to measure: it waits, and draws the moment it's shown
  let waiting = false;
  new ResizeObserver(() => { if (waiting && data && stage.clientWidth) { waiting = false; render(true); } }).observe(stage);

  return {
    update(d) {
      const sig = (x) => JSON.stringify([x.units.map(u => [u.key, u.n, u.done, u.open, (u.solved || []).length]), x.current, x.below]);
      const changed = !data || sig(d) !== sig(data);
      data = d;
      if (!stage.clientWidth) { waiting ||= changed || !L; return; }
      if (changed || !L) render(true);
    },
    refresh() { if (!data) return; if (stage.clientWidth) render(false); else waiting = true; },
  };
}
