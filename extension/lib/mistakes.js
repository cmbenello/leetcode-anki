// What tripped you up, and how often you get it right first time.
//
// After an Accepted that came after a miss (a wrong submission or a failed
// Run), the rating card asks what the miss was: one key, from the list
// below. Four are careless slips (the ones practice should drive to zero),
// two are about the solution itself. accuracy() turns that, and the wrong
// submissions already counted on every attempt, into the numbers the new tab
// shows and the reminder you get when your first Run passes the samples.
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
// the reminder before you've tagged enough misses to know your own
export const DEFAULT_WATCH = Object.freeze(['edge', 'bounds']);

const DAY = 864e5;

/**
 * attempts: [{ ts, correct, fails, failedRuns?, mistake? }] (background.js learnerState)
 * → {
 *     week, prev:  { solves, firstTry, rate }   this week and the one before: Accepted
 *                  with no wrong submission first (a failed Run you caught is fine)
 *     month:       { solves, misses, tagged }   last 30 days: solves with a miss, and how many you tagged
 *     mistakes:    [{ key, label, careless, n }] last 30 days, most first
 *     careless:    how many of those were careless slips
 *     watch:       [{ key, label, tip, n }]      your two usual careless slips (60 days, at
 *                  least twice each), else the classic two
 *     usual:       whether watch is yours or the default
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
    for (const a of xs) if (MISTAKE_BY_KEY[a.mistake]) m.set(a.mistake, (m.get(a.mistake) || 0) + 1);
    return m;
  };
  const c30 = count(month);
  const mistakes = MISTAKES.filter(m => c30.has(m.key)).map(m => ({ key: m.key, label: m.label, careless: m.careless, n: c30.get(m.key) }))
    .sort((a, b) => b.n - a.n);

  const c60 = count(solves(now - 60 * DAY, now + 1));
  let watch = [...c60].filter(([k, n]) => MISTAKE_BY_KEY[k].careless && n >= 2)
    .sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, n]) => ({ ...MISTAKE_BY_KEY[k], n }));
  const usual = watch.length > 0;
  if (!usual) watch = DEFAULT_WATCH.map(k => ({ ...MISTAKE_BY_KEY[k], n: 0 }));

  return {
    week, prev,
    month: { solves: month.length, misses: missed.length, tagged: missed.filter(a => MISTAKE_BY_KEY[a.mistake]).length },
    mistakes, careless: mistakes.filter(m => m.careless).reduce((s, m) => s + m.n, 0),
    watch, usual,
  };
}
