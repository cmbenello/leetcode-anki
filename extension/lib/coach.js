// The ICPC coach: Claude reads how your practice is going and adjusts the
// curriculum.
//
// After solves (at most every COACH_MIN_GAP_MS) the extension sends a compact
// summary: every unit's progress, your recent attempts on both sites (time,
// wrong submissions, failed Runs, how hard it felt, peeks), the model's
// ability per concept, the coach's previous plan, and a shortlist of
// problems it may pick from. It answers with a plan in a fixed JSON shape
// (structured outputs), which is checked here before anything uses it:
//   focus    the 1–2 units (or drills) to work on now
//   need     per-unit solve targets, raised where you're shaky (3–10)
//   drills   up to 3 short extra branches on the tree for a weakness it can
//            point to in your attempts ("DP: state design", off DP basics)
//   picks    today's problems, chosen from the shortlist, each with a reason
//   note     a few sentences on what it sees and what to do next
// Unknown units, tags or problems are dropped, numbers are clamped, and the
// extension falls back to its own rules whenever there's no plan.
//
// The request goes to the Claude API with your own key (Options). The
// extension has no build step, so this is the HTTP API called with fetch
// rather than the SDK. Pure except callCoach at the bottom.

import { UNIT_BY_KEY } from './curriculum.js';

export const COACH_MODEL = 'claude-opus-5-5';
export const COACH_MIN_GAP_MS = 20 * 60e3;
export const MAX_DRILLS = 3;
export const NEED_RANGE = [3, 10];
export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';

export const COACH_SYSTEM = `You coach one student preparing for the ICPC. They want to do really well, and they are starting from little knowledge. Their practice runs through a browser extension with a fixed curriculum of units (a technique at a Codeforces rating band, opening once the units it builds on are done) and a daily set of problems from Codeforces and LeetCode.

You get their curriculum progress, their recent attempts, the predictor's ability per concept, your previous plan, and a shortlist of problems you may assign. Return a plan in the given JSON shape.

How to coach:
- Read the attempts for evidence: wrong submissions and failed runs before Accepted, long times, problems that felt hard, editorial peeks, problems given up on. A weakness needs at least two attempts showing it; name those problems in the evidence.
- focus: one or two keys (units or your drills) to work on now. Prefer finishing a unit they're close on, and don't let them skip a weak foundation that later units build on.
- need: raise a unit's solve target (up to 10) where they pass but shakily, lower it (down to 3) where they're clearly strong. Leave units alone otherwise; the default is 5.
- drills: at most three short extra branches for a specific, evidenced weakness, hanging off the unit it belongs to, with the Codeforces and/or LeetCode tags and a rating range that target it. Keep a previous drill (same key) while it's still needed; drop it once it's done or no longer relevant.
- picks: exactly the number of problems asked for, only ids from the shortlist. Mostly "learn" (around a 60-70% predicted chance), one "stretch" (harder, around 40%) when four or more are asked for, and use "review" only for a problem that revisits a weakness. Each "why" says in one short sentence what that problem trains.
- note: two to four plain sentences to the student: what you see in their recent work and what to do next. Be specific (problems, numbers), honest about what's weak, and practical about ICPC: first-try correctness, implementation speed, reading the whole statement, edge cases.
- Stay consistent with your previous plan unless the new attempts give a reason to change it.`;

// The plan's shape. Structured outputs can't express numeric bounds, so
// validatePlan clamps numbers and counts.
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'weaknesses', 'focus', 'need', 'drills', 'picks'],
  properties: {
    note: { type: 'string' },
    weaknesses: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['area', 'evidence'],
               properties: { area: { type: 'string' }, evidence: { type: 'string' } } },
    },
    focus: { type: 'array', items: { type: 'string' } },
    need: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['unit', 'solves', 'why'],
               properties: { unit: { type: 'string' }, solves: { type: 'integer' }, why: { type: 'string' } } },
    },
    drills: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['key', 'label', 'parent', 'cfTags', 'lcTags', 'low', 'high', 'solves', 'why'],
        properties: {
          key: { type: 'string' }, label: { type: 'string' }, parent: { type: 'string' },
          cfTags: { type: 'array', items: { type: 'string' } }, lcTags: { type: 'array', items: { type: 'string' } },
          low: { type: 'integer' }, high: { type: 'integer' }, solves: { type: 'integer' }, why: { type: 'string' },
        },
      },
    },
    picks: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'slot', 'why'],
               properties: { id: { type: 'string' }, slot: { type: 'string', enum: ['learn', 'stretch', 'review'] }, why: { type: 'string' } } },
    },
  },
};

const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 864e5)) : null);
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The summary sent to the coach (a plain object; the caller JSON-encodes it).
 * state: curriculumState(...)      attempts: recent attempts in curriculum terms, newest last
 *   [{ title, site, rating, difficulty, tags, correct, fails, failedRuns, seconds, felt, peeked, hints, t }]
 * mastery: lib/model.js mastery(st)  plan: the previous validated plan or null
 * candidates: [{ id, title, site, rating, difficulty, tags, unit, p }]
 */
export function coachInput({ state, attempts = [], mastery = [], plan = null, candidates = [], today = [], n = 4, since = null, now = Date.now() }) {
  const confident = mastery.filter(m => m.confident);
  return {
    student: { goal: 'ICPC, aiming high', startedCurriculumDaysAgo: ago(since, now), problemsPerDay: n },
    units: state.units.map(u => ({
      key: u.key, label: u.label, ...(u.drill ? { drillOf: u.after[0] } : {}), band: u.band, buildsOn: u.after,
      solved: u.n, need: u.need, inUpperHalf: u.top, status: u.done ? 'done' : u.open ? (state.current.includes(u.key) ? 'now' : 'open') : 'locked',
      lastSolvedDaysAgo: ago(u.last, now),
    })),
    recentAttempts: attempts.slice(-40).map(a => ({
      problem: clip(a.title, 80), site: a.site, rating: a.rating ?? null, ...(a.difficulty ? { difficulty: a.difficulty } : {}),
      tags: (a.tags || []).slice(0, 5), solved: !!a.correct, wrongSubmissions: a.fails ?? null, failedRuns: a.failedRuns ?? 0,
      minutes: a.seconds ? Math.round(a.seconds / 60) : null, felt: a.felt ?? null, peekedEditorial: !!a.peeked,
      hints: a.hints || 0, daysAgo: ago(a.t, now),
    })),
    abilityByConcept: {
      weakest: confident.slice(0, 6).map(m => ({ concept: m.concept, rating: Math.round(m.theta), attempts: m.n })),
      strongest: confident.slice(-6).reverse().map(m => ({ concept: m.concept, rating: Math.round(m.theta), attempts: m.n })),
    },
    todaysSet: today.map(x => ({ id: x.slug, slot: x.slot, done: !!x.done })),
    previousPlan: plan ? { focus: plan.focus, need: plan.needList, drills: plan.drills.map(d => ({ key: d.key, label: d.label, parent: d.after[0], solves: d.need })), note: plan.note } : null,
    shortlist: candidates.map(c => ({ id: c.id, title: clip(c.title, 80), site: c.site, rating: c.rating, ...(c.difficulty ? { difficulty: c.difficulty } : {}),
                                      tags: (c.tags || []).slice(0, 5), unit: c.unit, predictedChance: Math.round(c.p * 100) / 100 })),
    picksWanted: n,
  };
}

const slugKey = (s) => clip(s, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));

/**
 * Check and normalise the coach's answer. Anything that doesn't fit is
 * dropped rather than trusted.
 * known: { cfTags: Set, lcTags: Set, candidateIds: Set }   prevDrills: drills already on the tree (kept start dates)
 * → { note, weaknesses, focus, need: { [unit]: n }, needList, drills: [unit-shaped], picks, at }
 */
export function validatePlan(raw, { cfTags = new Set(), lcTags = new Set(), candidateIds = new Set(), prevDrills = [], now = Date.now(), n = 4 } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('the coach sent no plan');
  const prev = new Map(prevDrills.map(d => [d.key, d]));
  const drills = [];
  for (const d of (raw.drills || []).slice(0, MAX_DRILLS)) {
    const parent = UNIT_BY_KEY[d?.parent];
    if (!parent) continue;
    const cf = (d.cfTags || []).filter(t => cfTags.has(t));
    const lc = (d.lcTags || []).filter(t => lcTags.has(t));
    if (!cf.length && !lc.length) continue;
    const key = `drill-${slugKey(d.key || d.label)}`;
    if (key === 'drill-' || drills.some(x => x.key === key)) continue;
    const low = clamp(d.low, 800, 3400), high = clamp(Math.max(d.high, low + 100), low + 100, 3500);
    drills.push({
      key, label: clip(d.label, 48) || 'drill', short: clip(d.label, 28) || 'drill', topic: parent.topic,
      band: [low, high], cf, lc, after: [parent.key], drill: true, need: clamp(d.solves, 2, 6),
      why: clip(d.why, 200), since: prev.get(key)?.since ?? now,       // solves count from when it was added
    });
  }
  const drillKeys = new Set(drills.map(d => d.key));
  const valid = (k) => !!UNIT_BY_KEY[k] || drillKeys.has(k);
  const need = {}, needList = [];
  for (const x of raw.need || []) {
    if (!UNIT_BY_KEY[x?.unit] || need[x.unit] != null) continue;
    need[x.unit] = clamp(x.solves, NEED_RANGE[0], NEED_RANGE[1]);
    needList.push({ unit: x.unit, solves: need[x.unit], why: clip(x.why, 160) });
  }
  const picks = [];
  for (const x of raw.picks || []) {
    if (!candidateIds.has(x?.id) || picks.some(p => p.id === x.id)) continue;
    picks.push({ id: x.id, slot: ['learn', 'stretch', 'review'].includes(x.slot) ? x.slot : 'learn', why: clip(x.why, 140) });
    if (picks.length >= n) break;
  }
  return {
    note: clip(raw.note, 700),
    weaknesses: (raw.weaknesses || []).slice(0, 3).map(w => ({ area: clip(w?.area, 60), evidence: clip(w?.evidence, 200) })).filter(w => w.area),
    focus: (raw.focus || []).filter(valid).slice(0, 2),
    need, needList, drills, picks, at: now,
  };
}

/** The request body for one coaching call. */
export function coachRequest(input) {
  return {
    model: COACH_MODEL,
    max_tokens: 16000,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: PLAN_SCHEMA } },
    // on a policy decline, Anthropic's recommended fallback model answers instead
    fallbacks: 'default',
    system: COACH_SYSTEM,
    messages: [{ role: 'user', content: `Here is where the student is. Plan their next steps.\n\n${JSON.stringify(input)}` }],
  };
}

/** The plan JSON out of an API response, or an error that says why not. */
export function parseCoachResponse(res) {
  if (res?.stop_reason === 'refusal') throw new Error('the coach declined this request');
  if (res?.stop_reason === 'max_tokens') throw new Error('the coach ran out of room before finishing its plan');
  const text = (res?.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  if (!text) throw new Error('the coach answered with no plan');
  try { return JSON.parse(text); } catch (e) { throw new Error('the coach’s plan wasn’t valid JSON'); }
}

/** POST to the Claude API with the student's key. Throws an Error with a readable message. */
export async function callCoach(apiKey, input, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': API_VERSION,
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        // the request comes from an extension page; the API asks callers to opt in to that
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(coachRequest(input)),
    });
  } catch (e) {
    throw new Error('couldn’t reach the Claude API (offline?)');
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json())?.error?.message || ''; } catch (e) { /* not JSON */ }
    const why = res.status === 401 ? 'the API key was rejected'
      : res.status === 429 ? 'rate limited, will try again later'
      : res.status === 529 || res.status >= 500 ? 'the Claude API is busy, will try again later'
      : `the Claude API said ${res.status}${msg ? `: ${msg}` : ''}`;
    const err = new Error(why);
    err.status = res.status;
    throw err;
  }
  return parseCoachResponse(await res.json());
}
