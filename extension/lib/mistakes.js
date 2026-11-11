// What tripped you up, and how often you get it right first time.
//
// After an Accepted that came after a miss (a wrong submission or a failed
// Run), the rating card asks what the miss was: any of the list below (one
// key each; a miss can be more than one thing). Four are careless slips (the ones practice should drive to zero),
// two are about the solution itself. accuracy() turns that, and the wrong
// submissions already counted on every attempt, into the numbers the new tab
// shows (and the coach and the tracker README read).
// Pure: tested in tests/mistakes.test.js.

export const MISTAKES = Object.freeze([
  { key: 'bounds',  label: 'off-by-one', careless: true,  tip: 'loop bounds, < vs <=, the last index' },
  { key: 'edge',    label: 'edge case',  careless: true,  tip: 'empty, one element, all equal, the largest input' },
  { key: 'misread', label: 'misread',    careless: true,  tip: 're-read what to return and the constraints' },
  { key: 'typo',    label: 'typo',       careless: true,  tip: 'read each line once for a wrong variable or a missing line' },
  { key: 'idea',    label: 'wrong idea', careless: false, tip: 'try to break your idea with a small example' },
  { key: 'slow',    label: 'too slow',   careless: false, tip: 'worst-case complexity against the limits' },
]);
export const MISTAKE_BY_KEY = Object.freeze(Object.fromEntries(MISTAKES.map(m => [m.key, m])));

const DAY = 864e5;

// The slips on a history entry or attempt, in list order: `mistakes` (a list)
// or, from before you could pick several, `mistake` (one key). Unknown keys
// are dropped.
export function mistakesOf(x) {
  const given = Array.isArray(x?.mistakes) ? x.mistakes : x?.mistake != null ? [x.mistake] : [];
  return MISTAKES.map(m => m.key).filter(k => given.includes(k));
}

/**
 * attempts: [{ ts, correct, fails, failedRuns?, mistakes? }] (background.js learnerState)
 * → {
 *     week, prev:  { solves, firstTry, rate }   this week and the one before: Accepted
 *                  with no wrong submission first (a failed Run you caught is fine)
 *     month:       { solves, misses, tagged }   last 30 days: solves with a miss, and how many you tagged
 *     mistakes:    [{ key, label, careless, n }] last 30 days, most first
 *                  (a solve tagged with two slips counts once for each)
 *     careless:    how many of those were careless slips
 *   }
 */
export function accuracy(attempts = [], { now = Date.now() } = {}) {
  const solves = (from, to) => attempts.filter(a => a.correct && a.fails != null && a.ts >= from && a.ts < to);
  const rate = (xs) => {
    const first = xs.filter(a => a.fails === 0).length;
    return { solves: xs.length, firstTry: first, rate: xs.length ? first / xs.length : null };
  };
  const week = rate(solves(now - 7 * DAY, now + 1));
  const prev = rate(solves(now - 14 * DAY, now - 7 * DAY));

  const month = solves(now - 30 * DAY, now + 1);
  const missed = month.filter(a => a.fails > 0 || (a.failedRuns || 0) > 0);
  const count = (xs) => {
    const m = new Map();
    for (const a of xs) for (const k of mistakesOf(a)) m.set(k, (m.get(k) || 0) + 1);
    return m;
  };
  const c30 = count(month);
  const mistakes = MISTAKES.filter(m => c30.has(m.key)).map(m => ({ key: m.key, label: m.label, careless: m.careless, n: c30.get(m.key) }))
    .sort((a, b) => b.n - a.n);

  return {
    week, prev,
    month: { solves: month.length, misses: missed.length, tagged: missed.filter(a => mistakesOf(a).length).length },
    mistakes, careless: mistakes.filter(m => m.careless).reduce((s, m) => s + m.n, 0),
  };
}
