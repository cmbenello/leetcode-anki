// Codeforces: the problem catalog and your submissions, from the public API.
//
// No page scraping is needed: problemset.problems lists every problem with a
// difficulty rating (800–3500) and tags, and user.status returns every
// submission a handle has made, with verdicts and times. The extension keeps
// a compact snapshot of the catalog (data/cf-catalog.json, refreshed weekly
// in the background) and your submissions in chrome.storage.
//
// Problems are keyed "cf-<contest>-<index>" (e.g. cf-1462-D): safe in paths
// and never confused with a LeetCode slug. Drill names them "cf:1462/D".
//
// Ratings go straight into the learner model as the item's prior difficulty
// (lib/model.js priorBeta), as Drill does with its Codeforces bank: a
// problem rated R is one a user rated R solves about half the time.
// Codeforces tags are mapped onto the LeetCode tag slugs that mean the same
// thing, so ability carries across the two sites; tags with no LeetCode
// equivalent (constructive algorithms, flows, …) stay "cf:<tag>".
// Pure except the two fetch helpers at the bottom.

import { perceivedScore } from './model.js';

export const CF_API = 'https://codeforces.com/api';

export const CF_TO_LC = Object.freeze({
  'dp': 'dynamic-programming', 'greedy': 'greedy', 'math': 'math', 'implementation': 'simulation',
  'brute force': 'enumeration', 'binary search': 'binary-search', 'sortings': 'sorting', 'graphs': 'graph',
  'dfs and similar': 'depth-first-search', 'trees': 'tree', 'number theory': 'number-theory',
  'combinatorics': 'combinatorics', 'strings': 'string', 'bitmasks': 'bitmask', 'two pointers': 'two-pointers',
  'geometry': 'geometry', 'dsu': 'union-find', 'divide and conquer': 'divide-and-conquer', 'interactive': 'interactive',
  'games': 'game-theory', 'shortest paths': 'shortest-path', 'probabilities': 'probability-and-statistics',
  'hashing': 'hash-function', 'matrices': 'matrix', 'string suffix structures': 'suffix-array',
  'chinese remainder theorem': 'number-theory',
});

/** Concepts (model tags) for a Codeforces problem's tags. */
export function cfConcepts(tags = []) {
  const out = new Set();
  for (const t of tags) {
    if (t.startsWith('*')) continue;                     // "*special" isn't a technique
    out.add(CF_TO_LC[t] || `cf:${t.replace(/\s+/g, '-')}`);
  }
  return [...out];
}

export const cfSlug = (contestId, index) => `cf-${contestId}-${index}`;
export function parseCfSlug(slug) {
  const m = /^cf-(\d+)-([A-Za-z0-9]+)$/.exec(String(slug || ''));
  return m ? { contestId: Number(m[1]), index: m[2] } : null;
}
export const isCf = (slug) => String(slug || '').startsWith('cf-');
export function cfUrl(slug) {
  const p = parseCfSlug(slug);
  if (!p) return null;
  // contests past 100000 are gyms (ICPC regionals live there)
  return p.contestId >= 100000
    ? `https://codeforces.com/gym/${p.contestId}/problem/${p.index}`
    : `https://codeforces.com/problemset/problem/${p.contestId}/${p.index}`;
}
export const drillCfId = (slug) => { const p = parseCfSlug(slug); return p ? `cf:${p.contestId}/${p.index}` : null; };

/**
 * The snapshot shape (data/cf-catalog.json and chrome.storage "cfCatalog"):
 * { fetchedAt, tags: [tag names], rows: [[contestId, index, name, rating, [tag ids], solvedCount]] }
 * Rated programming problems only.
 */
export function snapshotFromApi(result, now = Date.now()) {
  const solved = new Map((result.problemStatistics || []).map(s => [`${s.contestId}/${s.index}`, s.solvedCount]));
  const tagIds = new Map();
  const rows = [];
  for (const p of result.problems || []) {
    if (!p.contestId || !p.rating || (p.type && p.type !== 'PROGRAMMING')) continue;
    const ids = (p.tags || []).filter(t => !t.startsWith('*')).map(t => {
      if (!tagIds.has(t)) tagIds.set(t, tagIds.size);
      return tagIds.get(t);
    });
    rows.push([p.contestId, p.index, p.name, p.rating, ids, solved.get(`${p.contestId}/${p.index}`) ?? 0]);
  }
  return { fetchedAt: now, tags: [...tagIds.keys()], rows };
}

/** Snapshot → [{ slug, contestId, index, title, rating, tags (CF names), concepts, solved }] */
export function parseSnapshot(snap) {
  if (!snap?.rows) return [];
  const names = snap.tags || [];
  return snap.rows.map(([contestId, index, title, rating, ids, solved]) => {
    const tags = (ids || []).map(i => names[i]).filter(Boolean);
    return { slug: cfSlug(contestId, index), contestId, index, title, rating, tags, concepts: cfConcepts(tags), solved: solved ?? 0, site: 'codeforces' };
  });
}

// Verdicts that say nothing about the solution: it never ran, or is still running.
const NEUTRAL = new Set(['COMPILATION_ERROR', 'SKIPPED', 'TESTING', 'SUBMITTED', 'REJECTED', 'CRASHED', 'IDLENESS_LIMIT_EXCEEDED', 'SECURITY_VIOLATED']);

/** API submissions → compact { id, t (ms), slug, v (verdict), c (contestant?) }, programming problems only. */
export function compactSubs(apiSubs = []) {
  const out = [];
  for (const s of apiSubs) {
    const p = s.problem;
    if (!p?.contestId || !p.index || !s.verdict) continue;
    out.push({ id: s.id, t: s.creationTimeSeconds * 1000, slug: cfSlug(p.contestId, p.index), v: s.verdict,
               c: s.author?.participantType === 'CONTESTANT' ? 1 : 0, l: s.programmingLanguage || null });
  }
  return out;
}

/** Merge new compact submissions into stored ones, by id, oldest first. */
export function mergeSubs(old = [], fresh = []) {
  const by = new Map(old.map(s => [s.id, s]));
  for (const s of fresh) by.set(s.id, s);
  return [...by.values()].sort((a, b) => a.t - b.t);
}

const SESSION_GAP_MS = 3 * 3600e3;

/**
 * Submissions → attempts for the learner model, one per problem per sitting
 * (submissions more than 3h apart start a new one), like LeetCode's
 * ungraded sessions: solved if any Accepted ("OK"), `fails` = wrong
 * submissions before it (compile errors don't count), `ts` = the Accepted
 * (or the last try), `seconds` = first submission to Accepted, a lower bound
 * on how long it took.
 * bySlug: { [slug]: { concepts } } for tags (a problem not in the catalog uses none).
 */
export function cfAttempts(subs = [], bySlug = {}, grades = {}) {
  const per = new Map();
  for (const s of subs) {
    if (NEUTRAL.has(s.v)) continue;
    let arr = per.get(s.slug);
    if (!arr) per.set(s.slug, arr = []);
    arr.push(s);
  }
  const out = [];
  for (const [slug, arr] of per) {
    arr.sort((a, b) => a.t - b.t);
    const tags = bySlug[slug]?.concepts || [];
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const ok = group.findIndex(g => g.v === 'OK');
      const end = ok >= 0 ? group[ok] : group[group.length - 1];
      // the rating card on Codeforces (content/codeforces.js): how hard it felt,
      // and the time from opening the problem to Accepted
      const g = ok >= 0 ? grades[end.id] : null;
      out.push({ slug, ts: end.t, correct: ok >= 0 ? 1 : 0, tags, pPred: null,
                 seconds: g?.seconds ?? (ok > 0 ? Math.round((end.t - group[0].t) / 1000) : null),
                 verdict: end.v, factors: null, kind: group.some(x => x.c) ? 'cf-contest' : 'cf',
                 fails: ok >= 0 ? ok : group.length, site: 'codeforces',
                 perceived: g?.perceived ?? null, score: ok >= 0 ? perceivedScore(g?.perceived) : 0 });
      group = [];
    };
    for (const s of arr) {
      if (group.length && s.t - group[group.length - 1].t > SESSION_GAP_MS) flush();
      // after an Accepted, later submissions in the sitting (resubmits) don't make a new attempt
      if (group.some(g => g.v === 'OK')) continue;
      group.push(s);
    }
    flush();
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/** Problems you've solved on Codeforces: { [slug]: first Accepted ms } */
export function cfSolved(subs = []) {
  const out = {};
  for (const s of subs) if (s.v === 'OK' && !(out[s.slug] <= s.t)) out[s.slug] = s.t;
  return out;
}

// ---------- network ----------
async function cfGet(path) {
  const res = await fetch(`${CF_API}/${path}`);
  if (!res.ok) throw new Error(`Codeforces ${res.status}`);
  const j = await res.json();
  if (j.status !== 'OK') throw new Error(`Codeforces: ${j.comment || 'request failed'}`);
  return j.result;
}
export const fetchCfCatalog = async () => snapshotFromApi(await cfGet('problemset.problems'));
export const fetchCfStatus = (handle, from = 1, count = 10000) =>
  cfGet(`user.status?handle=${encodeURIComponent(handle)}&from=${from}&count=${count}`);
