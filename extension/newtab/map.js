// The ICPC map: the curriculum's units as regions of a territory you explore.
//
//   the page   a field of small hexagons inside an oval
//   regions    one per unit (lib/curriculum.js), grouped by topic: each
//              topic takes a slice of the oval, like the practice ring's
//              arcs, basics around the middle and harder units further out
//              (distance = how many units it builds on, in a chain). Every
//              unit gets about the same area.
//   filling    each solve that counts toward a unit lights tiles in its
//              region, spreading out from the region's centre; a finished
//              unit is fully lit
//   fog        units you can't start yet stay dark; the ones opening next
//              show faintly, so the edge of what you know is always visible
//
// New solves light up with a short animation (the last state is kept per
// browser), so you can watch it grow. Hover a region for the unit, click it
// for problems to try. Pure layout (mapLayout) plus a canvas renderer
// (mountMap); tested in tests/map.test.js.

const TAU = Math.PI * 2;
const HUB = 0.24;                       // where the first ring of units starts, in units of the oval's radius
const TARGET_TILES = 2600;

/** How many units each unit builds on, in the longest chain (0 for the root). */
export function depths(units) {
  const by = Object.fromEntries(units.map(u => [u.key, u])), d = {};
  const f = (u) => (d[u.key] ??= u.after.length ? 1 + Math.max(...u.after.map(k => (by[k] ? f(by[k]) : 0))) : 0);
  units.forEach(f);
  return d;
}

/**
 * Pure layout: units → regions of a hex field.
 * units: [{ key, topic, after, band }]   topics: [{ key, hue }] in slice order
 * → { width, height, cx, cy, rx, ry, size, tiles: [{ x, y, region }], regions: [{ key, hue, seed, tiles (indices,
 *     nearest the centre first), cx, cy }], index: (x, y) → tile index or -1 }
 */
export function mapLayout(units, topics, { width, height, iterations = 10 } = {}) {
  const cx = width / 2, cy = height / 2, rx = width / 2 - 26, ry = height / 2 - 20;
  const hubPx = Math.max(56, ry * 0.26);
  const d = depths(units);
  const list = units.filter(u => !u.drill);
  const N = list.length || 1;

  // seeds: each topic a slice sized by its unit count; within it, units by
  // depth, each depth a band of the oval holding its share of the area
  const byDepth = [...list].sort((a, b) => d[a.key] - d[b.key]);
  const maxD = Math.max(0, ...list.map(u => d[u.key]));
  const cum = []; let c = 0;
  for (let k = 0; k <= maxD; k++) { c += list.filter(u => d[u.key] === k).length; cum[k] = c; }
  const bandR = (k) => {                                  // the middle of depth k's band, equal area per unit
    const a = k ? cum[k - 1] / N : 0, b = cum[k] / N;
    const r2 = (f) => Math.sqrt(HUB * HUB + (1 - HUB * HUB) * f);
    return (r2(a) + r2(b)) / 2;
  };
  const hueOf = Object.fromEntries(topics.map(t => [t.key, t.hue]));
  const order = topics.map(t => t.key).filter(k => list.some(u => u.topic === k));
  const total = list.length;
  let a0 = -Math.PI / 2;
  const seeds = [];
  for (const tk of order) {
    const mine = byDepth.filter(u => u.topic === tk);
    const span = TAU * mine.length / total;
    const layers = {};
    for (const u of mine) (layers[d[u.key]] ??= []).push(u);
    for (const [k, us] of Object.entries(layers)) {
      us.sort((p, q) => p.band[0] - q.band[0]);
      us.forEach((u, i) => {
        const ang = a0 + span * (i + 0.5) / us.length + (Number(k) % 2 ? span * 0.08 : 0);   // a little stagger between layers
        const r = bandR(Number(k));
        seeds.push({ key: u.key, topic: tk, hue: hueOf[tk] ?? 210, x: cx + Math.cos(ang) * r * rx, y: cy + Math.sin(ang) * r * ry, ang, r });
      });
    }
    a0 += span;
  }

  // the hex field inside the oval
  const size = Math.sqrt((Math.PI * rx * ry) / (TARGET_TILES * 2.598));
  const w = Math.sqrt(3) * size, h = 1.5 * size;
  const rows = Math.ceil((2 * ry) / h) + 2, cols = Math.ceil((2 * rx) / w) + 2;
  const x0 = cx - (cols / 2) * w, y0 = cy - (rows / 2) * h;
  const tiles = [], grid = new Map();
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const x = x0 + q * w + (r % 2 ? w / 2 : 0), y = y0 + r * h;
      const nd = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (nd > 1 || Math.hypot(x - cx, y - cy) < hubPx) continue;   // a round hole in the middle for the count
      grid.set(`${r},${q}`, tiles.length);
      tiles.push({ x, y, r, q, nd, region: -1 });
    }
  }

  // each tile to its nearest seed, then a few rounds of moving each seed to
  // its region's middle (Lloyd), which evens the regions out
  const assign = () => {
    for (const t of tiles) {
      let best = 0, bd = Infinity;
      for (let i = 0; i < seeds.length; i++) {
        const dx = (t.x - seeds[i].x) / rx, dy = (t.y - seeds[i].y) / ry, dd = dx * dx + dy * dy;
        if (dd < bd) { bd = dd; best = i; }
      }
      t.region = best;
    }
  };
  assign();
  for (let it = 0; it < iterations; it++) {
    const sx = new Float64Array(seeds.length), sy = new Float64Array(seeds.length), n = new Float64Array(seeds.length);
    for (const t of tiles) { sx[t.region] += t.x; sy[t.region] += t.y; n[t.region] += 1; }
    // move halfway, so a unit doesn't wander far from its topic or depth
    seeds.forEach((s, i) => { if (n[i]) { s.x = (s.x + sx[i] / n[i]) / 2; s.y = (s.y + sy[i] / n[i]) / 2; } });
    assign();
  }

  const regions = seeds.map(s => ({ key: s.key, topic: s.topic, hue: s.hue, seed: { x: s.x, y: s.y }, tiles: [], cx: 0, cy: 0 }));
  tiles.forEach((t, i) => regions[t.region].tiles.push(i));
  for (const g of regions) {
    // fill order: nearest the region's middle first, so it grows outward
    g.tiles.sort((i, j) => Math.hypot(tiles[i].x - g.seed.x, tiles[i].y - g.seed.y) - Math.hypot(tiles[j].x - g.seed.x, tiles[j].y - g.seed.y));
    const n = g.tiles.length || 1;
    g.cx = g.tiles.reduce((s, i) => s + tiles[i].x, 0) / n;
    g.cy = g.tiles.reduce((s, i) => s + tiles[i].y, 0) / n;
  }

  // the tile under a point: check the nearest row's neighbours
  const index = (px, py) => {
    const r0 = Math.round((py - y0) / h);
    let best = -1, bd = size * size;
    for (let r = r0 - 1; r <= r0 + 1; r++) {
      const q0 = Math.round((px - x0 - (r % 2 ? w / 2 : 0)) / w);
      for (let q = q0 - 1; q <= q0 + 1; q++) {
        const i = grid.get(`${r},${q}`);
        if (i == null) continue;
        const dd = (tiles[i].x - px) ** 2 + (tiles[i].y - py) ** 2;
        if (dd < bd) { bd = dd; best = i; }
      }
    }
    return best;
  };
  const neighbours = (t) => {
    const odd = t.r % 2;
    const offs = odd ? [[0, 1], [0, -1], [-1, 0], [-1, 1], [1, 0], [1, 1]] : [[0, 1], [0, -1], [-1, -1], [-1, 0], [1, -1], [1, 0]];
    return offs.map(([dr, dq]) => grid.get(`${t.r + dr},${t.q + dq}`) ?? -1);
  };
  return { width, height, cx, cy, rx, ry, size, tiles, regions, index, neighbours };
}

/** How many of a region's tiles to light: all when done, else its share of solves toward the target. */
export function litCount(region, unit, status) {
  const n = region.tiles.length;
  if (status === 'done') return n;
  if (status !== 'now' && status !== 'open') return 0;
  const need = unit.need ?? 5;
  return Math.round(n * Math.min(1, (unit.n || 0) / need));
}

// ---------------------------------------------------------------- canvas ----
const hsla = (h, s, l, a) => `hsla(${h}, ${s}%, ${l}%, ${a})`;

/**
 * Mount the map. Returns { update({ units, current, statusOf, topics, done, total, week }) }.
 * statusOf(unit) → 'done' | 'now' | 'open' | 'next' | 'locked'
 */
export function mountMap(root, { onUnit, onOpen } = {}) {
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
  let data = null, L = null, W = 0, H = 0, dpr = 1, hover = -1, anim = null;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KEY = 'lcanki.mapLit';                 // how many tiles each region had lit last time
  let prevLit = {};
  try { prevLit = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { prevLit = {}; }

  function size() {
    W = Math.min(stage.clientWidth || 1000, 1200);
    H = Math.round(Math.min(Math.max(W * 0.58, 460), 680));
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    stage.style.height = `${H}px`;
  }

  function hexPath(p, x, y, s) {
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + k * Math.PI / 3;
      const px = x + Math.cos(a) * s, py = y + Math.sin(a) * s;
      if (k) p.lineTo(px, py); else p.moveTo(px, py);
    }
    p.closePath();
  }

  // everything that doesn't change with hover or animation, as paths
  let paint = null;
  function build() {
    const units = Object.fromEntries(data.units.map(u => [u.key, u]));
    const s = L.size * 0.9;
    paint = { regions: [] };
    const lit = {};
    for (const g of L.regions) {
      const u = units[g.key];
      const st = u ? data.statusOf(u) : 'locked';
      const nLit = u ? litCount(g, u, st) : 0;
      lit[g.key] = nLit;
      const base = new Path2D(), on = new Path2D();
      g.tiles.forEach((ti, j) => hexPath(j < nLit ? on : base, L.tiles[ti].x, L.tiles[ti].y, s));
      paint.regions.push({ g, u, st, nLit, base, on });
    }
    // borders between regions
    const edges = new Path2D();
    L.tiles.forEach((t) => {
      const nb = L.neighbours(t);
      for (let k = 0; k < 6; k++) {
        const j = nb[k];
        if (j >= 0 && L.tiles[j].region === t.region) continue;
        // the shared edge, roughly: between this tile's corners facing that neighbour
        const dirs = t.r % 2 ? [0, 3, 4, 5, 2, 1] : [0, 3, 4, 5, 2, 1];
        const a1 = Math.PI / 6 + ((dirs[k] + 5) % 6) * Math.PI / 3, a2 = Math.PI / 6 + dirs[k] * Math.PI / 3;
        edges.moveTo(t.x + Math.cos(a1) * L.size, t.y + Math.sin(a1) * L.size);
        edges.lineTo(t.x + Math.cos(a2) * L.size, t.y + Math.sin(a2) * L.size);
      }
    });
    paint.edges = edges;
    return lit;
  }

  function draw(now = performance.now()) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!L || !paint) return;
    const s = L.size * 0.9;
    for (const p of paint.regions) {
      const h = p.g.hue, on = hover >= 0 && L.regions[hover] === p.g;
      // the unlit part of the region: fog for what's ahead, a tint for what's open
      const base = { done: 0.1, now: on ? 0.2 : 0.14, open: on ? 0.17 : 0.1, next: on ? 0.1 : 0.05, locked: on ? 0.05 : 0.022 }[p.st];
      ctx.fillStyle = p.st === 'locked' || p.st === 'next' ? `rgba(206,210,217,${base})` : hsla(h, 40, 62, base);
      ctx.fill(p.base);
      // lit tiles, growing in when they're new
      if (p.nLit) {
        const from = anim?.from[p.g.key] ?? p.nLit;
        if (!anim || from >= p.nLit) {
          ctx.fillStyle = hsla(h, 52, on ? 74 : 66, p.st === 'done' ? 0.78 : 0.9);
          ctx.fill(p.on);
        } else {
          ctx.fillStyle = hsla(h, 52, on ? 74 : 66, p.st === 'done' ? 0.78 : 0.9);
          const t = (now - anim.start) / anim.ms;
          for (let j = 0; j < p.nLit; j++) {
            const ti = p.g.tiles[j];
            let k = 1;
            if (j >= from) {
              const delay = anim.first ? L.tiles[ti].nd * 0.7 : ((j - from) / Math.max(1, p.nLit - from)) * 0.6;
              k = Math.max(0, Math.min(1, (t - delay) / 0.4));
            }
            if (k <= 0) continue;
            ctx.globalAlpha = k;
            const path = new Path2D();
            hexPath(path, L.tiles[ti].x, L.tiles[ti].y, s * (0.4 + 0.6 * k));
            ctx.fill(path);
          }
          ctx.globalAlpha = 1;
        }
      }
    }
    ctx.strokeStyle = 'rgba(206,210,217,0.13)';
    ctx.lineWidth = 1;
    ctx.stroke(paint.edges);
    // names: every region you can see; the ones you're on, brighter
    ctx.font = '11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of paint.regions) {
      const on = hover >= 0 && L.regions[hover] === p.g;
      // names on what you've done or can work on; the fog ahead stays quiet (hover to see)
      if (!p.u || ((p.st === 'locked' || p.st === 'next') && !on)) continue;
      const txt = p.u.short || p.u.label;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(23,24,27,0.85)';
      ctx.strokeText(txt, p.g.cx, p.g.cy);
      ctx.fillStyle = p.st === 'now' || on ? 'rgba(240,242,245,0.98)' : p.st === 'done' ? 'rgba(225,228,233,0.62)' : 'rgba(225,228,233,0.85)';
      ctx.font = p.st === 'now' ? '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' : '11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(txt, p.g.cx, p.g.cy);
    }
    if (anim) {
      if (now - anim.start < anim.ms * 1.8) requestAnimationFrame(draw);
      else anim = null;
    }
  }

  function regionAt(e) {
    if (!L) return -1;
    const r = canvas.getBoundingClientRect();
    const i = L.index(e.clientX - r.left, e.clientY - r.top);
    return i >= 0 ? L.tiles[i].region : -1;
  }
  canvas.addEventListener('pointermove', (e) => {
    const g = regionAt(e);
    if (g !== hover) { hover = g; if (!anim) draw(); }
    if (g < 0) { tip.hidden = true; canvas.style.cursor = 'default'; return; }
    const p = paint.regions[g];
    const st = p.st, u = p.u;
    canvas.style.cursor = st === 'locked' || st === 'next' ? 'default' : 'pointer';
    tip.textContent = '';
    const b = document.createElement('b'); b.textContent = u.label;
    const line = document.createElement('div');
    const need = u.need ?? 5;
    line.textContent = st === 'done' ? 'done' : st === 'now' || st === 'open' ? `${Math.min(u.n || 0, need)} of ${need} solved${st === 'now' ? ' · you’re on this' : ''}` : st === 'next' ? 'opens next' : 'still in the fog';
    const after = u.after.map(k => data.units.find(x => x.key === k)).filter(x => x && !x.done).map(x => x.short || x.label);
    tip.append(b, line);
    if ((st === 'next' || st === 'locked') && after.length) {
      const why = document.createElement('div'); why.className = 'map-tip-dim'; why.textContent = `after ${after.join(' and ')}`;
      tip.appendChild(why);
    } else if (st !== 'next' && st !== 'locked') {
      const why = document.createElement('div'); why.className = 'map-tip-dim'; why.textContent = 'click for problems to try';
      tip.appendChild(why);
    }
    tip.hidden = false;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    tip.style.left = `${Math.min(W - tip.offsetWidth - 6, x + 14)}px`;
    tip.style.top = `${y - tip.offsetHeight - 12 < 0 ? y + 14 : y - tip.offsetHeight - 12}px`;
  });
  canvas.addEventListener('pointerleave', () => { hover = -1; tip.hidden = true; if (!anim) draw(); });
  canvas.addEventListener('click', async (e) => {
    const g = regionAt(e);
    if (g < 0) { picks.hidden = true; return; }
    const p = paint.regions[g];
    if (p.st === 'locked' || p.st === 'next' || !onUnit) return;
    tip.hidden = true;
    const r = canvas.getBoundingClientRect();
    picks.style.left = `${Math.min(W - 260, e.clientX - r.left + 10)}px`;
    picks.style.top = `${Math.min(H - 120, e.clientY - r.top + 10)}px`;
    picks.textContent = '';
    const head = document.createElement('div'); head.className = 'map-tip-dim'; head.textContent = `${p.u.short || p.u.label} · try`;
    const body = document.createElement('div'); body.textContent = 'finding some…';
    picks.append(head, body);
    picks.hidden = false;
    const recs = (await onUnit(p.u.key)) || [];
    body.textContent = '';
    for (const x of recs) {
      const a = document.createElement('a');
      a.href = x.href || x.url;
      a.textContent = x.title;
      a.addEventListener('click', (ev) => { if (onOpen) { ev.preventDefault(); onOpen(x); } });
      body.appendChild(a);
    }
    if (!recs.length) body.textContent = 'nothing new to try here';
  });
  document.addEventListener('pointerdown', (e) => { if (!picks.hidden && !picks.contains(e.target) && e.target !== canvas) picks.hidden = true; });

  function render(animate) {
    size();
    L = mapLayout(data.units, data.topics, { width: W, height: H });
    const lit = build();
    root.querySelector('.map-done').textContent = data.done;
    root.querySelector('.map-total').textContent = `of ${data.total} units`;
    root.querySelector('.map-week').textContent = data.week ? `${data.week} solved this week` : '';
    // grow in what's new since last time (everything, the first time)
    const first = !Object.keys(prevLit).length;
    const grew = Object.keys(lit).some(k => lit[k] > (prevLit[k] || 0));
    if (animate && !reduced && grew) {
      anim = { start: performance.now(), ms: first ? 1400 : 1100, first, from: first ? {} : { ...prevLit } };
      if (first) for (const k of Object.keys(lit)) anim.from[k] = 0;
    }
    prevLit = lit;
    try { localStorage.setItem(KEY, JSON.stringify(lit)); } catch (e) { /* fine */ }
    draw();
  }

  let rt = 0;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (data && root.offsetParent) render(false); }, 150); });

  return {
    update(d) {
      const changed = !data || JSON.stringify(d.units.map(u => [u.key, u.n, u.done, u.open])) !== JSON.stringify(data.units.map(u => [u.key, u.n, u.done, u.open]))
        || JSON.stringify(d.current) !== JSON.stringify(data.current);
      data = d;
      if (changed || !L) render(true);
    },
    /** Redraw at the current size (after being hidden). */
    refresh() { if (data) render(false); },
  };
}
