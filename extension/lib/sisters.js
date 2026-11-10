// Sister problems: a recent clean solve that stands in for reviewing older ones.
//
// Reviewing every problem you've ever solved doesn't scale: "Due now" grows
// with everything you add. What a review checks is that you can still do
// that KIND of problem, and a fresh problem of the same kind checks it
// better than one you may remember the answer to. So a clean solve counts as
// a review of the older problems it covers:
//
//   * same family: topic + subtopic (lib/topics.js, lib/subtopics.js), or
//     either one in the other's LeetCode "Similar Questions";
//   * at least as hard: a Medium covers Easies and Mediums, never a Hard;
//   * clean: cleanScore (lib/strength.js) of at least COVER_MIN, so at most
//     two wrong submissions (Runs count a third) or a "tricky" feel, no
//     editorial peek;
//   * after the old one was last touched, and while it is due or within
//     COVER_AHEAD_MS of being due (a problem reviewed yesterday isn't).
//
// A covered problem is rescheduled as if you'd reviewed it at the sister's
// time (Good for a clean solve, Hard for a scrappy one) and the cover is
// noted on the card (`coverage`), but nothing is added to its history:
// the learner model only learns from attempts on the problem itself.
// Pure: tested in tests/sisters.test.js.

import { cleanScore } from './strength.js';

export const RANK = Object.freeze({ Easy: 0, Medium: 1, Hard: 2 });
export const COVER_MIN = 0.65;
export const COVER_AHEAD_MS = 2 * 864e5;
export const GOOD_AT = 0.9;              // cleanScore that reviews as Good; under it, Hard
const Q = { HARD: 3, GOOD: 4 };
const KEEP_COVERAGE = 20;

/**
 * Clean solves that can cover sisters, oldest first.
 * attempts: the model's attempts (background.js cardsToAttempts)
 * infoOf(slug) → { family, rank, similar } or null when the problem is unknown
 */
export function solvesFrom(attempts, infoOf) {
  const out = [];
  for (const a of attempts) {
    if (!a.correct || !(a.ts > 1)) continue;           // NeetCode's undated solves have no time
    const score = cleanScore(a);
    if (score < COVER_MIN) continue;
    const info = infoOf(a.slug);
    if (!info?.family || info.rank == null) continue;
    out.push({ slug: a.slug, t: a.ts, ...info, q: score >= GOOD_AT ? Q.GOOD : Q.HARD });
  }
  return out.sort((x, y) => x.t - y.t);
}

/** The last time you did anything with a problem: graded it, submitted it, or a sister covered it. */
export function lastTouch(card) {
  let t = 0;
  for (const h of card.history || []) if (h.t > t) t = h.t;
  for (const s of card.submissions || []) if (!s.undated && s.t > t) t = s.t;
  for (const c of card.coverage || []) if (c.t > t) t = c.t;
  return t;
}

/** Does this solve stand in for reviewing that card? (both carry { slug, family, rank, similar }) */
export function covers(solve, card) {
  if (solve.slug === card.slug || solve.rank < card.rank) return false;
  return solve.family === card.family
    || (card.similar || []).includes(solve.slug)
    || (solve.similar || []).includes(card.slug);
}

/**
 * Apply sister solves to the cards they cover, in time order.
 * cards:   review cards you've solved (the caller filters)
 * solves:  solvesFrom(...)
 * infoOf:  as for solvesFrom
 * gradeFn(card, quality, atMs) → { card } (lib/sm2.js grade)
 * → the cards that changed, with new schedules and `coverage` entries
 */
export function settleCoverage(cards, solves, infoOf, gradeFn, now = Date.now()) {
  const changed = [];
  for (const card of cards) {
    const info = infoOf(card.slug);
    if (!info?.family || info.rank == null) continue;
    const me = { slug: card.slug, ...info };
    let c = card, touched = lastTouch(card), hit = false;
    for (const s of solves) {
      if (s.t <= touched || s.t > now) continue;
      if ((c.due ?? 0) > s.t + COVER_AHEAD_MS) continue;
      if (!covers(s, me)) continue;
      const g = gradeFn(c, s.q, s.t).card;
      c = { ...g, history: card.history, coverage: [...(c.coverage || []), { t: s.t, by: s.slug }].slice(-KEEP_COVERAGE) };
      touched = s.t;
      hit = true;
    }
    if (hit) changed.push(c);
  }
  return changed;
}

/**
 * Group due cards into families, biggest and most overdue first:
 * [{ family, cards: [...], rank (the hardest due), oldest (earliest due) }]
 */
export function dueFamilies(due, infoOf) {
  const by = new Map();
  for (const c of due) {
    const info = infoOf(c.slug);
    const key = info?.family || 'other/core';
    let f = by.get(key);
    if (!f) by.set(key, f = { family: key, cards: [], rank: 0, oldest: Infinity, similar: new Set() });
    f.cards.push(c);
    f.rank = Math.max(f.rank, info?.rank ?? 0);
    f.oldest = Math.min(f.oldest, c.due ?? 0);
    for (const s of info?.similar || []) f.similar.add(s);
  }
  return [...by.values()]
    .map(f => ({ ...f, similar: [...f.similar] }))
    .sort((a, b) => b.cards.length - a.cards.length || a.oldest - b.oldest);
}
