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
//   picks    today's problems, chosen from the shortlist (no hints about them:
//            the student hasn't read them yet)
//   note     a few sentences on what it sees and what to do next
// Unknown units, tags or problems are dropped, numbers are clamped, and the
// extension falls back to its own rules whenever there's no plan.
//
// It runs on your own Claude Code: the extension sends the request to a
// small local helper (native/coach-host.mjs, registered with Chrome by
// native/install.sh), which runs `claude -p` with every tool off and the
// plan's JSON schema, and passes the answer back. No API key; it uses
// whatever account the claude CLI is logged in with (Opus unless Options
// says otherwise).
// Pure: the native messaging lives in background.js.

import { UNIT_BY_KEY } from './curriculum.js';

export const COACH_HOST = 'com.leetcode_anki.coach';   // native messaging host (native/install.sh)
export const COACH_MIN_GAP_MS = 20 * 60e3;
export const MAX_DRILLS = 3;
export const NEED_RANGE = [3, 10];

// The system prompt, for what you practise: LeetCode for interviews (the
// default), or the ICPC with Codeforces as well.
const COACH_ROLE = {
  leetcode: `You coach one student getting very good at LeetCode for coding interviews. They want to be consistently strong: solve mediums and hards quickly and correctly on the first submission, so careless mistakes matter as much as missing techniques. Their practice runs through a browser extension with a fixed curriculum of units (a technique at a difficulty band, on a Codeforces-like scale where LeetCode Easy is about 800-1200, Medium 1200-1900 and Hard 1800-2600, opening once the units it builds on are done) and a daily set of LeetCode problems.`,
  icpc: `You coach one student preparing for the ICPC. They want to do really well, and they are starting from little knowledge. Their practice runs through a browser extension with a fixed curriculum of units (a technique at a Codeforces rating band, opening once the units it builds on are done) and a daily set of problems from Codeforces and LeetCode.`,
};
const COACH_HOW = (cf) => `You get their curriculum progress, their recent attempts, the predictor's ability per concept, your previous plan, and a shortlist of problems you may assign. Return a plan in the given JSON shape.

How to coach:
- Read the attempts for evidence: wrong submissions and failed runs before Accepted, what the student said tripped them up (off-by-one, edge case, misread, typo, wrong idea, too slow), long times, problems that felt hard, editorial peeks (solved with peekedEditorial means they got Accepted after looking at the editorial or solutions, which is not giving up), problems given up on (solved: false). A weakness needs at least two attempts showing it; its area is two to four words and its evidence one line (at most 15 words) naming those past problems. At most three weaknesses.
- focus: one or two keys (units or your drills) to work on now. Prefer finishing a unit they're close on, and don't let them skip a weak foundation that later units build on.
- need: raise a unit's solve target (up to 10) where they pass but shakily, lower it (down to 3) where they're clearly strong. Leave units alone otherwise; the default is 5.
- drills: at most three short extra branches for a specific, evidenced weakness, hanging off the unit it belongs to, with ${cf ? 'the Codeforces and/or LeetCode tags' : 'the LeetCode tags'} and a rating range that target it. Its label is 2-4 words (it's shown on a tree), its why one sentence. Keep a previous drill (same key) while it's still needed; drop it once it's done or no longer relevant.
- picks: exactly the number of problems asked for, only ids from the shortlist. Mostly "learn" (around a 60-70% predicted chance), one "stretch" (harder, around 40%) when four or more are asked for, and use "review" only for a problem that revisits a weakness.
- Never describe, summarise or hint at what an assigned (shortlist) problem asks or how to solve it: the student hasn't read it yet, and any hint spoils it. Talk about their past attempts, not upcoming problems.
- note: at most 35 words, one or two plain sentences to the student: the one thing to fix and what to do next. Be specific about their past attempts and practical about ${cf ? 'ICPC (first-try correctness, speed, reading the whole statement, edge cases)' : 'interviews (first-try correctness, edge cases, checking the code before submitting, speed)'}.
- Stay consistent with your previous plan unless the new attempts give a reason to change it.`;
/** The coach's instructions: LeetCode for interviews, or the ICPC when Codeforces is on. */
export const coachSystem = ({ codeforces = false } = {}) => `${COACH_ROLE[codeforces ? 'icpc' : 'leetcode']}\n\n${COACH_HOW(codeforces)}`;
export const COACH_SYSTEM = coachSystem();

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
      items: { type: 'object', additionalProperties: false, required: ['id', 'slot'],
               properties: { id: { type: 'string' }, slot: { type: 'string', enum: ['learn', 'stretch', 'review'] } } },
    },
  },
};

const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 864e5)) : null);
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
/** Shorten at a word boundary, with … when anything was cut. */
export function clipWords(s, n) {
  const t = clip(s, 10000);
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1), sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
}
/** Keep whole sentences that fit; fall back to words. */
export function clipSentences(s, n) {
  const t = clip(s, 10000);
  if (t.length <= n) return t;
  const m = t.slice(0, n).match(/^.*[.!?](?=\s|$)/s);
  return m && m[0].length > n * 0.4 ? m[0] : clipWords(t, n);
}
/** A name short enough for the tree: the part before a colon, or the first few words. */
export const shortLabel = (s) => { const t = clip(s, 200), head = t.split(':')[0].trim(); return head.length >= 4 && head.length <= 26 ? head : clipWords(t, 26); };

/**
 * The summary sent to the coach (a plain object; the caller JSON-encodes it).
 * state: curriculumState(...)      attempts: recent attempts in curriculum terms, newest last
 *   [{ title, site, rating, difficulty, tags, correct, accepted, fails, failedRuns, seconds, felt, peeked, hints, t }]
 *   (accepted: got Accepted, even after a peek; correct alone is the model's view, where a peek is a miss)
 * mastery: lib/model.js mastery(st)  plan: the previous validated plan or null
 * candidates: [{ id, title, site, rating, difficulty, tags, unit, p }]
 */
export function coachInput({ state, attempts = [], mastery = [], plan = null, candidates = [], today = [], n = 4, since = null, now = Date.now(), codeforces = false, accuracy = null }) {
  const confident = mastery.filter(m => m.confident);
  return {
    student: { goal: codeforces ? 'ICPC, aiming high' : 'very strong at LeetCode for interviews: fast and right first time', startedCurriculumDaysAgo: ago(since, now), problemsPerDay: n },
    units: state.units.map(u => ({
      key: u.key, label: u.label, ...(u.drill ? { drillOf: u.after[0] } : {}), band: u.band, buildsOn: u.after,
      solved: u.n, need: u.need, inUpperHalf: u.top, status: u.done ? 'done' : u.open ? (state.current.includes(u.key) ? 'now' : 'open') : 'locked',
      lastSolvedDaysAgo: ago(u.last, now),
    })),
    // first-try rate and what they said tripped them up (lib/mistakes.js)
    ...(accuracy ? { accuracy: {
      firstTryThisWeek: accuracy.week.rate == null ? null : Math.round(accuracy.week.rate * 100) / 100,
      firstTryLastWeek: accuracy.prev.rate == null ? null : Math.round(accuracy.prev.rate * 100) / 100,
      trippedUpBy30Days: Object.fromEntries(accuracy.mistakes.map(m => [m.label, m.n])),
    } } : {}),
    recentAttempts: attempts.slice(-40).map(a => ({
      problem: clip(a.title, 80), site: a.site, rating: a.rating ?? null, ...(a.difficulty ? { difficulty: a.difficulty } : {}),
      tags: (a.tags || []).slice(0, 5), solved: !!(a.accepted ?? a.correct), wrongSubmissions: a.fails ?? null, failedRuns: a.failedRuns ?? 0,
      minutes: a.seconds ? Math.round(a.seconds / 60) : null, felt: a.felt ?? null, peekedEditorial: !!a.peeked,
      hints: a.hints || 0, ...(a.mistakes?.length ? { trippedUpBy: a.mistakes } : {}), daysAgo: ago(a.t, now),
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
export function validatePlan(raw, { cfTags = new Set(), lcTags = new Set(), candidateIds = new Set(), prevDrills = [], now = Date.now(), n = 4, units = null } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('the coach sent no plan');
  // units: the curriculum in use (unitsFor), so a plan can't name one that's left out
  const byKey = units ? Object.fromEntries(units.map(u => [u.key, u])) : UNIT_BY_KEY;
  const prev = new Map(prevDrills.map(d => [d.key, d]));
  const drills = [];
  for (const d of (raw.drills || []).slice(0, MAX_DRILLS)) {
    const parent = byKey[d?.parent];
    if (!parent) continue;
    const cf = (d.cfTags || []).filter(t => cfTags.has(t));
    const lc = (d.lcTags || []).filter(t => lcTags.has(t));
    if (!cf.length && !lc.length) continue;
    const key = `drill-${slugKey(d.key || d.label)}`;
    if (key === 'drill-' || drills.some(x => x.key === key)) continue;
    const low = clamp(d.low, 800, 3400), high = clamp(Math.max(d.high, low + 100), low + 100, 3500);
    drills.push({
      key, label: clipWords(d.label, 60) || 'drill', short: shortLabel(d.label) || 'drill', topic: parent.topic,
      band: [low, high], cf, lc, after: [parent.key], drill: true, need: clamp(d.solves, 2, 6),
      why: clipSentences(d.why, 220), since: prev.get(key)?.since ?? now,       // solves count from when it was added
    });
  }
  const drillKeys = new Set(drills.map(d => d.key));
  const valid = (k) => !!byKey[k] || drillKeys.has(k);
  const need = {}, needList = [];
  for (const x of raw.need || []) {
    if (!byKey[x?.unit] || need[x.unit] != null) continue;
    need[x.unit] = clamp(x.solves, NEED_RANGE[0], NEED_RANGE[1]);
    needList.push({ unit: x.unit, solves: need[x.unit], why: clipSentences(x.why, 200) });
  }
  const picks = [];
  for (const x of raw.picks || []) {
    if (!candidateIds.has(x?.id) || picks.some(p => p.id === x.id)) continue;
    picks.push({ id: x.id, slot: ['learn', 'stretch', 'review'].includes(x.slot) ? x.slot : 'learn' });
    if (picks.length >= n) break;
  }
  return {
    note: clipSentences(raw.note, 300),
    weaknesses: (raw.weaknesses || []).slice(0, 3).map(w => ({ area: clipWords(w?.area, 60), evidence: clipWords(w?.evidence, 180) })).filter(w => w.area),
    focus: (raw.focus || []).filter(valid).slice(0, 2),
    need, needList, drills, picks, at: now,
  };
}

// Which Claude runs the coach (the claude CLI's --model). Opus by default;
// Options can pick Sonnet or Haiku for lighter usage.
export const COACH_MODELS = ['opus', 'sonnet', 'haiku'];
export const DEFAULT_COACH_MODEL = 'opus';
export const coachModelOf = (m) => (COACH_MODELS.includes(m) ? m : DEFAULT_COACH_MODEL);

/** The message for the local helper: it runs claude with this system prompt, prompt, schema and model. */
export function coachMessage(input, model = DEFAULT_COACH_MODEL, { codeforces = false } = {}) {
  return {
    type: 'coach',
    model: coachModelOf(model),
    system: coachSystem({ codeforces }),
    schema: PLAN_SCHEMA,
    prompt: `Here is where the student is. Plan their next steps.\n\n${JSON.stringify(input)}`,
  };
}

/** What the extension should tell you when the helper can't be reached (chrome.runtime.lastError text). */
export function helperError(message = '') {
  if (/not found/i.test(message)) return 'the coach helper isn’t installed: run sh native/install.sh in the repo';
  if (/forbidden/i.test(message)) return 'the coach helper doesn’t know this extension: run sh native/install.sh <id from Options>';
  if (/exited|disconnect/i.test(message)) return 'the coach helper stopped: run sh native/install.sh again (node or claude may have moved)';
  return message || 'couldn’t reach the coach helper';
}
