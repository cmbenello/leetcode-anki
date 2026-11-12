// Service worker. Owns SR computation, storage writes, GitHub sync,
// LeetCode metadata fetching, and the daily reminder notification.

import { newCard, grade as applyGrade, BUTTONS, formatDuration } from './lib/sm2.js';
import {
  getCard, upsertCard, getSettings, setSettings, bumpStats, getStats, setStats, getCards, setCards,
  pushSyncQueue, getSyncQueue, setSyncQueue,
  getMeta, getAllMeta, upsertMeta,
  getSchemaVersion, setSchemaVersion,
  getGoals, setGoals, getActiveGoalId, setActiveGoalId, getCatalog, setCatalog,
  getPhasesRaw, setPhases,
} from './lib/storage.js';
import { replay, predict, recommend, evidenceFor, mastery, calibration, mulberry32, perceivedScore } from './lib/model.js';
import { makeGoal, goalMatches, goalProgress, PRESETS, INTERVIEW_TAGS, parseSlugList } from './lib/goals.js';
import { commitWithRetry } from './lib/github.js';
import { dayKeyMs, todayKey, lastNDayKeys } from './lib/dates.js';
import { fetchQuestionMeta, fetchCatalog } from './lib/leetcode-api.js';
import { sanitizeCards } from './lib/cards.js';
import { validatePhases, normalizePhases, phasesFor, phaseSummary } from './lib/phases.js';
import { primaryTopic, topicTags, TOPICS } from './lib/topics.js';
import { subtopicOf, subtopicTags, subtopicLabel } from './lib/subtopics.js';
import { topicStrength, cleanScore } from './lib/strength.js';
import { curriculumState, pickDaily, lcRating, inUnit, UNIT_BY_KEY, ICPC_TOPICS, LEARN_P, unitsFor, DAILY_MAX } from './lib/curriculum.js';
import { accuracy, MISTAKES, MISTAKE_BY_KEY, mistakesOf } from './lib/mistakes.js';
import { coachInput, validatePlan, coachMessage, helperError, coachModelOf, COACH_HOST, COACH_MIN_GAP_MS } from './lib/coach.js';
import { solvesFrom, settleCoverage, dueFamilies, RANK, COVER_MIN } from './lib/sisters.js';
import { parseSnapshot, compactSubs, mergeSubs, cfAttempts, cfSolved, fetchCfCatalog, fetchCfStatus, drillCfId, isCf, cfUrl, cfSlug } from './lib/codeforces.js';
import { problemSummary, problemFiles as cfProblemFiles, dashboard as cfDashboard, langExt, submissionUrl, parseSubmissionSource } from './lib/cf-tracker.js';

const LANG_EXT = {
  python: 'py', python3: 'py',
  cpp: 'cpp', c: 'c',
  java: 'java',
  javascript: 'js', typescript: 'ts',
  go: 'go', golang: 'go',
  rust: 'rs',
  kotlin: 'kt', swift: 'swift', ruby: 'rb', scala: 'scala',
  php: 'php', csharp: 'cs', 'c#': 'cs',
  plaintext: 'txt',
};

function extFor(language, fallbackLang) {
  return LANG_EXT[(language || '').toLowerCase()]
      || LANG_EXT[(fallbackLang || '').toLowerCase()]
      || 'txt';
}
function buttonLabelFor(q) { return BUTTONS.find(b => b.quality === q)?.label ?? String(q); }
function buttonIdFor(q)    { return BUTTONS.find(b => b.quality === q)?.id    ?? 'good'; }

// ---------- SPA navigation: tell content script to re-init ----------
chrome.webNavigation.onHistoryStateUpdated.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    chrome.tabs.sendMessage(details.tabId, { kind: 'spa-navigated' }).catch(() => {});
  },
  {
    url: [
      { hostSuffix: 'leetcode.com', pathPrefix: '/problems/' },
      { hostSuffix: 'leetcode.com', pathPrefix: '/problem/' },
      { hostSuffix: 'neetcode.io' },
    ],
  }
);

// ---------- message router ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg?.kind) {
        case 'getCardWithPredictions': {
          const slug = msg.slug;
          const difficulty = await difficultyOf(slug);          // first: nothing below may cost us this
          let card = await getCard(slug);
          if (!card) card = newCard(slug, msg.title);
          const predictions = {};
          try {
            const settings = await getSettings();
            for (const b of BUTTONS) predictions[b.id] = applyGrade(card, b.quality, settings).nextIntervalMin;
          } catch (e) { /* intervals are decoration */ }
          const starred = !!(card.starred || (await getPending())[slug]?.starred);
          sendResponse({ ok: true, card, predictions, starred, difficulty });
          break;
        }
        case 'getDifficulty': {
          sendResponse({ ok: true, difficulty: await difficultyOf(msg.slug) });
          break;
        }
        case 'setStar': {
          sendResponse(await setStar(msg.slug, !!msg.starred));
          break;
        }
        case 'grade': {
          const result = await handleGrade(msg);
          sendResponse(result);
          // No auto-advance — the content script will surface a "Next problem"
          // button after grading so the user controls when to move on.
          break;
        }
        case 'ensureMeta': {
          ensureMeta(msg.slug, msg.lcSlug).catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        case 'flushSyncQueue': {
          sendResponse(await flushSyncQueue());
          break;
        }
        case 'cfSync': {
          sendResponse(await cfSync({ force: true }));
          break;
        }
        case 'getUnitPicks': {
          sendResponse(await getUnitPicks(msg.unit, msg.k || 5));
          break;
        }
        case 'coachPing': {
          sendResponse(await pingHelper());
          break;
        }
        case 'coachRefresh': {
          const r = await coachRefresh({ force: true });
          sendResponse(r);
          break;
        }
        case 'getToday': {
          sendResponse(await getToday({ swap: msg.swap || null }));
          break;
        }
        case 'tagMistake': {
          sendResponse(await tagMistake(msg));
          break;
        }
        case 'hideProblem': {
          sendResponse(await hideProblem(msg));
          break;
        }
        case 'getHidden': {
          const h = await getHidden();
          sendResponse({ ok: true, hidden: Object.entries(h).map(([slug, x]) => ({ slug, ...x })).sort((a, b) => b.t - a.t) });
          break;
        }
        case 'getAccuracy': {
          sendResponse({ ok: true, ...accuracy((await learnerState()).attempts), kinds: MISTAKES });
          break;
        }
        case 'cfSubmitted': {
          watchCf({ tabId: sender?.tab?.id, slug: msg.slug || null, since: Number(msg.at) || Date.now() }).catch((e) => console.warn('[lcanki] codeforces watch', e));
          sendResponse({ ok: true, watching: true });
          break;
        }
        case 'cfGrade': {
          sendResponse(await cfGrade(msg));
          break;
        }
        case 'cfTrack': {
          sendResponse(await cfTrack());
          break;
        }
        case 'getCfState': {
          sendResponse(await getCfState());
          break;
        }
        case 'getDueList': {
          sendResponse(await getDueList());
          break;
        }
        case 'getCardStats': {
          sendResponse(await getCardStats(msg.slug));
          break;
        }
        case 'getSolvedCount': {
          const cards = await getCards();
          let solved = 0;
          for (const c of Object.values(cards)) {
            if (isSolved(c)) solved += 1;
          }
          sendResponse({ ok: true, solved, total: Object.keys(cards).length });
          break;
        }
        case 'updateDailyReminder': {
          await scheduleDailyReminder();
          sendResponse({ ok: true });
          break;
        }
        case 'fireReminderNow': {
          await fireDailyReminder();
          sendResponse({ ok: true });
          break;
        }
        case 'startSession': {
          sendResponse(await startSession(sender.tab?.id));
          break;
        }
        case 'startSessionAt': {
          sendResponse(await startSessionAt(msg.slug, sender.tab?.id));
          break;
        }
        case 'getGoals': {
          sendResponse(await getGoalsWithProgress());
          break;
        }
        case 'saveGoal': {
          sendResponse(await saveGoal(msg.goal || {}));
          break;
        }
        case 'deleteGoal': {
          sendResponse(await deleteGoal(msg.id));
          break;
        }
        case 'setActiveGoal': {
          await setActiveGoalId(msg.id ?? null);
          sendResponse({ ok: true });
          break;
        }
        case 'getHome': {
          sendResponse(await getHome());
          break;
        }
        case 'getGoalView': {
          sendResponse(await getGoalView(msg.id));
          break;
        }
        case 'getRecommendations': {
          sendResponse(await getRecommendations(msg.id, msg.k, msg.topic || null, msg.sub || null));
          break;
        }
        case 'getPhases': {
          sendResponse({ ok: true, phases: await loadPhases() });
          break;
        }
        case 'savePhases': {
          sendResponse(await savePhases(msg.phases));
          break;
        }
        case 'dismissRating': {
          sendResponse(await dismissRating(msg.slug));
          break;
        }
        case 'neetcodeProgress': {
          sendResponse(await mergeNeetcodeProgress(msg.slugs || [], !!msg.account));
          break;
        }
        case 'startImport': {
          sendResponse(await startImport(msg.perDay));
          break;
        }
        case 'importBatch': {
          sendResponse(await importBatch(msg.submissions || [], msg.cursor || {}));
          break;
        }
        case 'importProgress': {
          sendResponse(await importProgress(msg));
          break;
        }
        case 'getImportState': {
          sendResponse({ ok: true, state: await getImportState() });
          break;
        }
        case 'cancelImport': {
          await setImportState({ ...(await getImportState()), running: false, cancelled: true });
          sendResponse({ ok: true });
          break;
        }
        case 'exportDrill': {
          sendResponse({ ok: true, jsonl: await drillAttemptsJsonl() });
          break;
        }
        case 'cleanSubmissions': {
          sendResponse(await cleanSubmissions({ dryRun: !!msg.dryRun }));
          break;
        }
        case 'stopSession': {
          sendResponse(await stopSession());
          break;
        }
        case 'getSession': {
          sendResponse({ ok: true, session: await getSession() });
          break;
        }
        case 'skipInSession': {
          const tabId = sender.tab?.id;
          if (tabId) advanceSession(tabId).catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        case 'repairCardUrls': {
          sendResponse(await repairCardUrls());
          break;
        }
        case 'deleteCard': {
          sendResponse(await deleteCardBySlug(msg.slug));
          break;
        }
        case 'recordSubmission': {
          sendResponse(await recordSubmissionEvent(msg));
          break;
        }
        case 'quant-grade': {
          if (!quantSenderAllowed(sender)) { sendResponse({ ok: false, error: 'origin not allowed' }); break; }
          sendResponse(await syncQuantCard(msg.card));
          break;
        }
        case 'quant-grade-batch': {
          if (!quantSenderAllowed(sender)) { sendResponse({ ok: false, error: 'origin not allowed' }); break; }
          sendResponse(await syncQuantBatch(msg.cards || []));
          break;
        }
        case 'quant-list': {
          if (!quantSenderAllowed(sender)) { sendResponse({ ok: false, error: 'origin not allowed' }); break; }
          sendResponse({ ok: true, ids: Object.keys(await getQuantIndex()) });
          break;
        }
        case 'quant-cards': {
          // Read-only list of synced quant cards for the extension's own dashboard
          // pages (newtab/popup). No origin gate: external pages can't reach this
          // (not externally_connectable; the content relay only forwards grade/list).
          const qix = await getQuantIndex();
          sendResponse({ ok: true, cards: Object.keys(qix).map(id => Object.assign({ id: id, slug: id }, qix[id])) });
          break;
        }
        default:
          sendResponse({ ok: false, error: `unknown kind: ${msg?.kind}` });
      }
    } catch (e) {
      console.error('[lcanki bg]', e);
      sendResponse({ ok: false, error: e.message });
    }
  })();
  return true;
});

// ---------- titles ----------
// LeetCode slugs are derived from titles ("Pow(x, n)" -> "powx-n"), so a
// title whose letters contain the slug's letters is verifiably right.
const alnum = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const slugTitle = (slug) => String(slug || '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
function titleMatchesSlug(title, slug) { return !!title && alnum(title).includes(alnum(slug)); }

// Priority: LeetCode's own title (GraphQL meta) > a title that provably
// matches the slug > what we already had > what the page said > the slug.
// The old rule ("set once, never change") meant a title captured mid-
// navigation from the PREVIOUS problem stuck to the card forever.
function bestTitle(slug, existing, incoming, meta, site = null) {
  if (meta?.title && (meta.slug === slug || titleMatchesSlug(meta.title, slug))) return meta.title;
  if (titleMatchesSlug(existing, slug)) return existing;
  if (titleMatchesSlug(incoming, slug)) return incoming;
  // On LeetCode a title that doesn't contain the slug is almost certainly a
  // stale one from the previous page; the slug is a safer stand-in until
  // metadata lands. NeetCode slugs legitimately differ from titles.
  if (site === 'leetcode') return slugTitle(slug);
  return existing || incoming || slugTitle(slug);
}

// ---------- grade handler ----------
function siteFromUrl(url) {
  return (url || '').includes('neetcode.io') ? 'neetcode' : 'leetcode';
}
function siteLabel(s) { return s === 'neetcode' ? 'NeetCode' : 'LeetCode'; }
function problemUrl(site, slug) {
  return site === 'neetcode'
    ? `https://neetcode.io/problems/${slug}`
    : `https://leetcode.com/problems/${slug}/`;
}
// Strip /solution, /solutions, /description, /submissions, /editorial, /discuss
// etc. off the end of a problem URL, plus any query/hash. We always want to
// re-land on the bare editor view, never the solution viewer.
function normalizeProblemUrl(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^(\/(?:problems?|practice)\/[^/]+)/);
    if (!m) return url;
    const trailing = u.hostname.includes('leetcode.com') ? '/' : '';
    return `${u.protocol}//${u.host}${m[1]}${trailing}`;
  } catch {
    return url;
  }
}

// What tripped you up, from the card after the rating card (content/leetcode.js):
// goes on the rating you just gave, if it was in the last half hour. `mistakes`
// is the whole set you've picked so far (the card sends it again on every
// toggle, so an empty list clears it); a single `mistake` still works.
async function tagMistake({ slug, mistakes, mistake }) {
  const given = Array.isArray(mistakes) ? mistakes : mistake != null ? [mistake] : null;
  if (!given || given.some(k => !MISTAKE_BY_KEY[k])) return { ok: false, error: 'unknown mistake' };
  const card = slug ? await getCard(slug) : null;
  const h = card?.history?.at(-1);
  if (!h || Date.now() - h.t > 30 * 60e3) return { ok: false, error: 'no recent rating to tag' };
  const keys = mistakesOf({ mistakes: given });
  delete h.mistake;
  if (keys.length) h.mistakes = keys; else delete h.mistakes;
  await upsertCard(card);
  return { ok: true, mistakes: keys };
}

async function handleGrade({ slug, title, quality, durationMs, readingMs, codingMs, code, language, url, submission, factors, perceived }) {
  // how hard it felt (1 easy … 4 hard), from the rating card — the predictor's input
  const felt = [1, 2, 3, 4].includes(Number(perceived)) ? Number(perceived) : null;
  const settings = await getSettings();
  // Drill logs the model's prediction for every attempt so it can later show
  // whether its numbers were honest. That only works if the prediction is the
  // one you'd have seen when you STARTED: built from earlier attempts only and
  // evaluated at that moment. Building it from everything stored at grade time
  // leaked the outcome in — this attempt's own Accepted verdict is already
  // stored by then, so it counted as an earlier attempt, moving ability and
  // triggering the recall bonus (Drill's importer caught a 50% problem logged
  // as 78%).
  let pPred = null;
  try {
    const startedAt = factors?.startedAt ?? null;
    const prevGradeT = (await getCard(slug))?.history?.at(-1)?.t ?? 0;
    const asOf = startedAt ?? Date.now();
    // Tabs running an older content script don't send startedAt: then drop
    // everything on THIS problem since its last grade — conservative, no leak.
    const keep = startedAt
      ? (a) => a.ts < startedAt
      : (a) => !(a.slug === slug && a.ts > prevGradeT);
    const { st, known } = await learnerState({ keep });
    const item = known[slug] || { slug, tags: tagSlugs(await getMeta(slug)) };
    pPred = Math.round(predict(st, item, asOf).p * 1000) / 1000;
  } catch (e) { /* prediction is best-effort */ }
  const site = siteFromUrl(url);
  let existing = await getCard(slug);
  if (!existing) {
    // first rating: promote what was held for this problem into a real card
    const pend = await getPending();
    const held = pend[slug];
    existing = newCard(slug, held?.title || title, site);
    if (held) {
      existing.submissions = held.submissions;
      if (held.starred) existing.starred = true;
      if (held.url) existing.lastUrl = held.url;
      if (held.code != null) { existing.pendingCode = held.code; existing.pendingLang = held.lang; }
      delete pend[slug];
      await setPending(pend);
    }
  }
  existing.title = bestTitle(slug, existing.title, title, await getMeta(slug), site);
  existing.site = site;
  if (url) existing.lastUrl = normalizeProblemUrl(url);
  if (existing.noReview) { delete existing.noReview; existing.due = Date.now(); }   // rated now: it joins reviews

  const { card, prevIntervalMin, nextIntervalMin } = applyGrade(existing, quality, settings);
  card.history.push({
    t: Date.now(),
    q: quality,
    perceived: felt,
    button: buttonIdFor(quality),
    durationMs: durationMs ?? null,
    readingMs: readingMs ?? null,
    codingMs:  codingMs  ?? null,
    lang: language ?? null,
    submission: submission ?? null,
    factors: factors ?? null,       // { peeked, hints, failsBeforeAc, timeToAcMs, firstTryAc, startedAt, runs, failedRuns, firstRunMs, firstPassRunMs }
    pPred,
    pPredV: 2,                      // v1 predictions leaked the outcome; only v2 are trusted
  });
  // Code to commit: what the editor holds right now, else what we stashed at
  // the Accepted verdict. Then clear the stash — this grade owns it.
  const commitCode = code ?? card.pendingCode ?? null;
  const commitLang = language ?? card.pendingLang ?? null;
  const hadPending = card.pendingCode != null;
  delete card.pendingCode; delete card.pendingLang;
  delete card.pendingAt;   delete card.pendingStatus;

  await upsertCard(card);
  await bumpStats({ isLapse: quality < 3 });
  await ensureMeta(slug).catch(() => {});
  settleSisters().catch((e) => console.warn('[lcanki] sisters', e));   // this solve may review its sisters
  coachRefresh().catch(() => {});                                        // and may change the coach's plan

  // ONE commit per grade, carrying the grade you just gave. Previously sync
  // fired only on the Accepted verdict — which lands BEFORE you grade — so the
  // repo's meta.json/history/dashboards were always one grade behind, and a
  // grade with no fresh AC never reached GitHub at all.
  let syncError = null;
  const settings2 = await getSettings();
  if (settings2.syncEnabled && settings2.githubToken && settings2.githubRepo) {
    const label = buttonLabelFor(quality);
    const message = `${card.site}/${slug}: ${felt ? `felt ${felt}/4` : label} (${formatDuration(prevIntervalMin)} → ${formatDuration(nextIntervalMin)})`;
    const r = await syncToGitHub({
      card, code: commitCode, language: commitLang, url, settings: settings2, message,
    });
    if (!r.ok) {
      syncError = r.error;
      await pushSyncQueue({
        slug, t: Date.now(), reason: r.error,
        code: commitCode, language: commitLang, url, message,
      });
    }
  } else if (hadPending) {
    // Sync off: nothing to do with the stash; it was cleared above.
  }

  return { ok: true, prevIntervalMin, nextIntervalMin, syncError };
}

// Submissions for a problem you don't track yet wait here until you rate it.
// Rating turns them into a review card. Closing the bar (Esc / ×) stores the
// solve WITHOUT a review: a record with noReview set, never due, that still
// counts as solved (growth view, daily tracker, goals, the learner model).
// Rate it on a later attempt and it joins reviews like any other card.
const PENDING_KEY = 'pendingProblems';
async function getPending() { return (await chrome.storage.local.get(PENDING_KEY))[PENDING_KEY] || {}; }
async function setPending(p) {
  const cutoff = Date.now() - 14 * 864e5;                 // forget stale ones
  for (const [k, v] of Object.entries(p)) if ((v.at || 0) < cutoff) delete p[k];
  await chrome.storage.local.set({ [PENDING_KEY]: p });
}
const NEVER = Number.MAX_SAFE_INTEGER;
const inReview = (c) => !c.noReview;
async function dismissRating(slug) {
  if (!slug || (await getCard(slug))) return { ok: true, kept: true };   // tracked problems keep their history
  const pend = await getPending();
  const held = pend[slug];
  if (!held) return { ok: true, stored: false };
  const c = newCard(slug, held.title || slugTitle(slug), held.site || 'leetcode');
  c.submissions = held.submissions;
  if (held.starred) c.starred = true;
  if (held.url) c.lastUrl = held.url;
  if (held.code != null) {
    // the hourly sweep still commits an Accepted solution if sync is on
    c.pendingCode = held.code; c.pendingLang = held.lang ?? null;
    c.pendingAt = Date.now(); c.pendingStatus = 'Accepted';
  }
  c.noReview = true;
  c.due = NEVER;
  await upsertCard(c);
  delete pend[slug];
  await setPending(pend);
  settleSisters().catch(() => {});      // an unrated solve still reviews its sisters
  return { ok: true, stored: true };
}

// ★ "come back to this": on the card, or on the held solve until it becomes one.
async function setStar(slug, starred) {
  if (!slug) return { ok: false, error: 'missing slug' };
  const card = await getCard(slug);
  if (card) {
    if (starred) { card.starred = true; card.starredAt = Date.now(); } else { delete card.starred; delete card.starredAt; }
    await upsertCard(card);
    return { ok: true, starred };
  }
  const pend = await getPending();
  if (!pend[slug]) return { ok: false, error: 'nothing recorded for this problem yet' };
  if (starred) pend[slug].starred = true; else delete pend[slug].starred;
  await setPending(pend);
  return { ok: true, starred, pending: true };
}

async function recordSubmissionEvent({ slug, title, url, status, submissionId, source, detail, code, language }) {
  if (!slug || !status) return { ok: false, error: 'missing slug or status' };
  const prior = await getCard(slug);
  if (!prior) return holdSubmission({ slug, title, url, status, submissionId, source, detail, code, language });
  // url is null when the verdict landed after you navigated to another
  // problem — keep the card's known site instead of guessing from nothing.
  const site = url ? siteFromUrl(url) : (prior?.site || 'leetcode');
  const existing = prior ?? newCard(slug, title, site);
  existing.title = bestTitle(slug, existing.title, title, await getMeta(slug), site);
  existing.site = site;
  if (url) existing.lastUrl = normalizeProblemUrl(url);
  existing.submissions = existing.submissions || [];

  // Exact dedupe. The content script dedupes too, but it can be re-injected
  // (extension reload, SPA re-init) and lose its memory; storage can't.
  const id = submissionId ? String(submissionId) : null;
  if (id && existing.submissions.some(x => x.id === id)) {
    return { ok: true, duplicate: true };
  }

  const entry = { t: Date.now(), status, source: source || 'dom' };
  if (id) entry.id = id;
  if (detail) {
    if (detail.runtime)        entry.runtime = detail.runtime;
    if (detail.memory)         entry.memory = detail.memory;
    if (detail.totalCorrect != null)   entry.correct = detail.totalCorrect;
    if (detail.totalTestcases != null) entry.total = detail.totalTestcases;
  }
  existing.submissions.push(entry);

  // On Accepted, stash the code. The commit happens when you GRADE (one
  // commit per grade, with the grade in it). If you never grade, the hourly
  // sweep commits the stash so an Accepted solution is never lost.
  if (/accepted/i.test(status) && code != null) {
    existing.pendingCode = code;
    existing.pendingLang = language ?? null;
    existing.pendingAt = Date.now();
    existing.pendingStatus = status;
  }
  await upsertCard(existing);

  ensureMeta(slug).catch(() => {});
  return { ok: true };
}

async function holdSubmission({ slug, title, url, status, submissionId, source, detail, code, language }) {
  const pend = await getPending();
  const p = pend[slug] || { title, site: url ? siteFromUrl(url) : 'leetcode', url: null, submissions: [] };
  const id = submissionId ? String(submissionId) : null;
  if (id && p.submissions.some(x => x.id === id)) return { ok: true, duplicate: true, pending: true };
  const entry = { t: Date.now(), status, source: source || 'dom' };
  if (id) entry.id = id;
  if (detail?.runtime) entry.runtime = detail.runtime;
  if (detail?.memory) entry.memory = detail.memory;
  p.submissions.push(entry);
  if (title) p.title = bestTitle(slug, p.title, title, await getMeta(slug), p.site);
  if (url) p.url = normalizeProblemUrl(url);
  if (/accepted/i.test(status) && code != null) { p.code = code; p.lang = language ?? null; }
  p.at = Date.now();
  pend[slug] = p;
  await setPending(pend);
  ensureMeta(slug).catch(() => {});
  return { ok: true, pending: true };
}

async function deleteCardBySlug(slug) {
  if (!slug) return { ok: false, error: 'no slug' };
  const cards = await getCards();
  if (!cards[slug]) return { ok: false, error: 'card not found' };
  delete cards[slug];
  await setCards(cards);
  // If a session is active, drop the deleted slug from any remaining queue.
  const session = await getSession();
  if (session) {
    const before = session.queue.length;
    session.queue = session.queue.filter((q, i) => i < session.index || q.slug !== slug);
    if (session.queue.length !== before) await setSession(session);
  }
  return { ok: true };
}

// ---------- one-shot repair: backfill site + lastUrl on old cards ----------
async function repairCardUrls() {
  const cards = await getCards();
  const slugs = Object.keys(cards);
  let repaired = 0, lc = 0, nc = 0, errors = 0, skipped = 0;

  for (const slug of slugs) {
    const card = cards[slug];
    if (card.lastUrl) { skipped += 1; continue; }
    try {
      const meta = await fetchQuestionMeta(slug);
      if (meta) {
        card.site = 'leetcode';
        card.lastUrl = `https://leetcode.com/problems/${slug}/`;
        lc += 1;
      } else {
        // Slug doesn't exist on LeetCode — assume NeetCode. NC has a few
        // problems that don't exist on LC, plus NC sometimes uses a different
        // slug than LC for the same problem.
        card.site = 'neetcode';
        card.lastUrl = `https://neetcode.io/problems/${slug}`;
        nc += 1;
      }
      repaired += 1;
    } catch (e) {
      console.warn('[lcanki] repair failed for', slug, e?.message || e);
      errors += 1;
    }
    // Be polite to LeetCode's GraphQL — ~5 req/sec ceiling.
    await new Promise(r => setTimeout(r, 200));
  }
  await setCards(cards);
  return { ok: true, repaired, lc, nc, errors, skipped, total: slugs.length };
}

// ---------- practice session ----------
// session = { queue: [{slug, site, title}], index, completed, startedAt }
const SESSION_KEY = 'lcanki:session';

async function getSession() {
  const out = await chrome.storage.local.get(SESSION_KEY);
  return out[SESSION_KEY] ?? null;
}
async function setSession(s) {
  if (s == null) await chrome.storage.local.remove(SESSION_KEY);
  else await chrome.storage.local.set({ [SESSION_KEY]: s });
}

async function startSessionAt(slug, senderTabId) {
  const cards = await getCards();
  const clicked = cards[slug];
  if (!clicked) return { ok: false, error: 'card not found' };

  const now = Date.now();
  const due = Object.values(cards)
    .filter(c => (c.due ?? 0) <= now && c.slug !== slug)
    .sort((a, b) => (a.due ?? 0) - (b.due ?? 0));

  // Clicked card goes first, then the rest of due cards in due order.
  const ordered = [clicked, ...due];
  const queue = dedupeBySlug(ordered).map(c => ({
    slug: c.slug,
    site: c.site || 'leetcode',
    title: c.title,
    url: normalizeProblemUrl(c.lastUrl || problemUrl(c.site || 'leetcode', c.slug)),
  }));

  const session = { queue, index: 0, completed: 0, startedAt: Date.now() };
  await setSession(session);
  openProblem(queue[0].url, senderTabId);
  return { ok: true, session };
}

// A card counts as "solved" if any of: it has a recorded Accepted submission,
// it has a graded history entry whose submission was Accepted, or the user
// has graded it with non-fail at least once (reps > 0).
function isSolved(c) {
  if ((c.reps ?? 0) > 0) return true;
  if ((c.submissions ?? []).some(s => /accepted/i.test(s?.status || ''))) return true;
  if ((c.history ?? []).some(h => /accepted/i.test(h?.submission?.status || ''))) return true;
  return false;
}

function dedupeBySlug(cards) {
  const seen = new Set();
  const out = [];
  for (const c of cards) {
    if (seen.has(c.slug)) continue;
    seen.add(c.slug);
    out.push(c);
  }
  return out;
}

async function startSession(senderTabId) {
  const cards = await getCards();
  const now = Date.now();
  const due = Object.values(cards)
    .filter(c => (c.due ?? 0) <= now)
    .sort((a, b) => (a.due ?? 0) - (b.due ?? 0));

  if (!due.length) return { ok: false, error: 'no due problems' };

  const queue = dedupeBySlug(due).map(c => ({
    slug: c.slug,
    site: c.site || 'leetcode',
    title: c.title,
    // Prefer the exact URL the user last graded on. Slugs differ between
    // LeetCode and NeetCode for the same problem; only the captured URL is
    // a reliable "go back to where you were" identifier.
    url: normalizeProblemUrl(c.lastUrl || problemUrl(c.site || 'leetcode', c.slug)),
  }));
  const session = { queue, index: 0, completed: 0, startedAt: Date.now() };
  await setSession(session);

  // Navigate in the background. We do NOT await the tab API here because
  // the popup awaits this message response and chrome.tabs.update can
  // block while the popup is up, leaving the popup hung.
  openProblem(queue[0].url, senderTabId);

  return { ok: true, session };
}

// senderTabId is set when the request came from a page in a tab (the newtab
// dashboard, a problem page). Navigating THAT tab is what the user expects;
// the old code inspected the active tab's URL, saw chrome-extension://…/newtab,
// decided it wasn't a problem page, and opened a second tab.
function openProblem(url, senderTabId) {
  (async () => {
    try {
      if (senderTabId) { await chrome.tabs.update(senderTabId, { url }); return; }
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && /\/problems?\//.test(tab.url || '')) {
        await chrome.tabs.update(tab.id, { url });
      } else {
        await chrome.tabs.create({ url, active: true });
      }
    } catch (e) {
      console.warn('[lcanki] openProblem failed:', e?.message || e);
    }
  })();
}

async function stopSession() {
  await setSession(null);
  return { ok: true };
}

async function advanceSession(senderTabId) {
  const session = await getSession();
  if (!session) return;
  session.index += 1;
  session.completed += 1;

  if (session.index >= session.queue.length) {
    await setSession(null);
    chrome.notifications?.create('lcanki-session-done', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'Session complete',
      message: `Reviewed ${session.completed} problem${session.completed === 1 ? '' : 's'}.`,
      priority: 1,
    });
    return;
  }

  await setSession(session);
  const next = session.queue[session.index];
  const url = normalizeProblemUrl(next.url || problemUrl(next.site, next.slug));
  if (senderTabId) {
    chrome.tabs.update(senderTabId, { url }).catch(() => {});
  }
}

// ---------- metadata cache ----------
async function ensureMeta(slug, lcSlug) {
  if (!slug) return null;
  const existing = await getMeta(slug);
  // refresh every 7 days, but always retry if no metadata yet
  if (existing?.difficulty && Date.now() - (existing.fetchedAt ?? 0) < 7 * 24 * 3600 * 1000) {
    return existing;
  }
  try {
    // NeetCode slugs sometimes differ from LeetCode's. Caller can pass the
    // resolved LeetCode slug via `lcSlug`; we still store under the original
    // (NeetCode) slug so card lookups stay keyed by URL slug.
    const lookup = lcSlug || slug;
    const meta = await fetchQuestionMeta(lookup);
    if (meta) {
      await upsertMeta(slug, meta);
      const card = await getCard(slug);
      if (card) {
        const t = bestTitle(slug, card.title, null, meta);
        if (t !== card.title) { card.title = t; await upsertCard(card); }
      }
      return meta;
    }
  } catch (e) {
    console.warn('[lcanki] meta fetch failed', slug, e.message);
  }
  return existing;
}

// ---------- GitHub sync ----------
// Called from recordSubmissionEvent ONLY (on Accepted). Commits the current
// editor code plus regenerated dashboards. Not invoked on grade events.
async function syncToGitHub({ card, code, language, url, settings, message }) {
  const ext = extFor(language, settings.defaultLang);
  const slug = card.slug;
  const site = card.site || siteFromUrl(url);
  const dir = `${site}/${slug}`;
  const meta = await getMeta(slug);

  const files = [];

  if (code != null) {
    files.push({ path: `${dir}/solution.${ext}`, content: code });
  }

  files.push({ path: `${dir}/meta.json`, content: renderMetaJson(card, meta, url) });

  files.push({ path: `${dir}/README.md`, content: renderProblemReadme(card, meta) });

  // Seed notes.md once. Never overwrite — that's where the user writes their
  // approach. We track creation in card.notesCreated.
  let notesNewlyCreated = false;
  if (!card.notesCreated) {
    files.push({
      path: `${dir}/notes.md`,
      content: renderInitialNotes(card, meta),
    });
    notesNewlyCreated = true;
  }

  files.push({ path: `${site}/README.md`, content: await renderSiteReadme(site) });

  files.push({ path: 'log.md',     content: await renderLog() });
  files.push({ path: 'stats.json', content: JSON.stringify(await getStats(), null, 2) + '\n' });
  files.push({ path: 'README.md',  content: await renderReadme() });
  files.push({ path: 'drill/attempts.jsonl', content: await drillAttemptsJsonl() });

  const r = await commitWithRetry({
    token: settings.githubToken,
    repo: settings.githubRepo,
    message: message || `${site}/${slug}: sync`,
    files,
  });
  if (r.ok && notesNewlyCreated) {
    const fresh = await getCard(slug);
    if (fresh) { fresh.notesCreated = true; await upsertCard(fresh); }
  }
  return r;
}

// Build the per-problem file set for one card (used by the queue flush so a
// retry re-sends the REAL solution + meta, not just dashboards).
async function problemFiles(card, code, language, url, settings) {
  const site = card.site || siteFromUrl(url);
  const dir = `${site}/${card.slug}`;
  const meta = await getMeta(card.slug);
  const files = [];
  if (code != null) files.push({ path: `${dir}/solution.${extFor(language, settings.defaultLang)}`, content: code });
  files.push({ path: `${dir}/meta.json`, content: renderMetaJson(card, meta, url) });
  files.push({ path: `${dir}/README.md`, content: renderProblemReadme(card, meta) });
  return files;
}

function renderMetaJson(card, meta, url) {
  return JSON.stringify({
    slug: card.slug,
    title: card.title,
    site: card.site,
    url: url || card.lastUrl || null,
    difficulty: meta?.difficulty ?? null,
    tags: meta?.tags ?? [],
    intervalMin: card.intervalMin,
    ease: card.ease ?? 1,
    reps: card.reps,
    lapses: card.lapses,
    due: card.due,
    dueIso: new Date(card.due).toISOString(),
    history: card.history,
    submissions: card.submissions ?? [],
  }, null, 2) + '\n';
}

// ---------- learner model (ported from Drill — see lib/model.js) ----------

const tagSlugs = (meta) => (meta?.tags || []).map(t => t.slug);

// Per-problem metadata comes from a GraphQL lookup when you open a problem.
// Imported history covers hundreds of problems you haven't reopened, so fall
// back to the catalog (same source, one bulk download) for topics,
// difficulty and title — otherwise they'd land in the jungle as "other".
function metaWithCatalog(metaAll, cat) {
  const out = { ...metaAll };
  for (const slug of Object.keys(cat.bySlug)) {
    if (out[slug]?.tags?.length) continue;
    const c = cat.bySlug[slug];
    out[slug] = { ...(out[slug] || {}), title: out[slug]?.title || c.title, slug,
                  difficulty: out[slug]?.difficulty || c.difficulty, acRate: out[slug]?.acRate ?? c.acRate,
                  tags: (c.tags || []).map(t => ({ slug: t, name: t })), fromCatalog: true };
  }
  return out;
}

// A graded history entry is a SOLVE for the model only if it really was one:
// not graded Again, not after peeking at the editorial/solutions, and not
// attached to a failing verdict.
function attemptCorrect(h) {
  if (h.q === 0) return 0;
  if (h.factors?.peeked) return 0;
  if (h.submission?.status && !/accepted/i.test(h.submission.status)) return 0;
  return 1;
}

const SESSION_GAP_MS = 3 * 3600e3;
/**
 * Every attempt the model learns from:
 *   - graded attempts (history), scored by attemptCorrect;
 *   - submission sessions you never graded: no AC => you tried and left (a
 *     miss); AC => you solved it and closed the modal (a solve). Without
 *     these, walking away from a problem looked like never having tried it.
 */
function cardsToAttempts(cards, metaAll) {
  const out = [];
  for (const c of Object.values(cards)) {
    if (!c?.slug) continue;
    const tags = tagSlugs(metaAll[c.slug]);
    const hist = c.history ?? [];
    for (const h of hist) {
      // Pre-fix (v1) predictions had already seen the outcome — drop them
      // rather than let them pass for calibration evidence.
      const correct = attemptCorrect(h);
      out.push({ slug: c.slug, ts: h.t, correct, tags, pPred: h.pPredV === 2 ? (h.pPred ?? null) : null,
                 seconds: h.durationMs ? h.durationMs / 1000 : null, verdict: h.submission?.status ?? null,
                 factors: h.factors ?? null, kind: 'graded',
                 // how hard it felt: a solve rated 4 is weaker evidence than one rated 1
                 perceived: h.perceived ?? null, score: correct ? perceivedScore(h.perceived) : 0,
                 // how cleanly: wrong submissions before Accepted, hints opened (topic strength uses these)
                 fails: h.factors?.failsBeforeAc ?? null, hints: h.factors?.hints ?? 0,
                 failedRuns: h.factors?.failedRuns ?? 0,
                 // what tripped you up, when you said (lib/mistakes.js)
                 mistakes: mistakesOf(h) });
    }
    // NeetCode completions have no time: they can't join a submission session,
    // but they ARE evidence you solved it. Count one solve, placed at the very
    // start of history (no recall bonus, no fake activity), and only when
    // nothing dated already covers the problem.
    const allSubs = c.submissions ?? [];
    const dated = allSubs.filter(x => !x.undated);
    if (allSubs.some(x => x.undated) && !hist.length && !dated.length) {
      out.push({ slug: c.slug, ts: 1, correct: 1, tags, pPred: null, seconds: null,
                 verdict: 'Accepted', factors: null, kind: 'neetcode' });
    }
    const subs = dated.slice().sort((a, b) => a.t - b.t);
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const start = group[0].t, end = group[group.length - 1].t;
      const graded = hist.some(h => h.t >= start - 5 * 60e3 && h.t <= end + 6 * 3600e3);
      if (!graded) {
        const firstAc = group.findIndex(g => /accepted/i.test(g.status));
        const ac = firstAc >= 0;
        out.push({ slug: c.slug, ts: end, correct: ac ? 1 : 0, tags, pPred: null, seconds: null,
                   verdict: group[group.length - 1].status, factors: null, kind: ac ? 'ungraded-ac' : 'abandoned',
                   fails: ac ? firstAc : group.length });
      }
      group = [];
    };
    for (const sub of subs) {
      if (group.length && sub.t - group[group.length - 1].t > SESSION_GAP_MS) flush();
      group.push(sub);
    }
    flush();
  }
  return out.sort((a, b) => a.ts - b.ts);
}

let catalogMemo = { at: -1, rows: [], bySlug: {} };
async function catalogIndex() {
  const cat = await getCatalog();
  if (!cat) return catalogMemo;
  if (cat.fetchedAt !== catalogMemo.at) {
    const D = { E: 'Easy', M: 'Medium', H: 'Hard' };
    const rows = cat.rows.map(r => ({ slug: r.s, title: r.t, difficulty: D[r.d], acRate: r.a, paid: !!r.p, tags: r.g, id: r.n }));
    catalogMemo = { at: cat.fetchedAt, rows, bySlug: Object.fromEntries(rows.map(r => [r.slug, r])) };
  }
  return catalogMemo;
}

const CATALOG_MAX_AGE = 7 * 24 * 3600e3;
let catalogFetching = null;
let catalogStatus = { refreshing: false, done: 0, total: 0, error: null };

// The extension ships a snapshot (data/catalog.json, refreshed with
// scripts/update-catalog.mjs) so recommendations work the moment it's
// installed. Before this, the first new tab sat on "Thinking…" for ~30s
// while 42 catalog pages downloaded one after another.
async function loadBundledCatalog() {
  try {
    const res = await fetch(chrome.runtime.getURL('data/catalog.json'));
    const snap = await res.json();
    if (Array.isArray(snap?.rows) && snap.rows.length > 1000) {
      await chrome.storage.local.set({ catalog: { fetchedAt: snap.fetchedAt || 0, rows: snap.rows, bundled: true } });
      return true;
    }
  } catch (e) {
    console.warn('[lcanki] bundled catalog unavailable:', e?.message || e);
  }
  return false;
}

/** "Easy" | "Medium" | "Hard" for a LeetCode slug: its metadata, else the catalog. */
async function difficultyOf(slug) {
  if (!slug) return null;
  try {
    const m = (await getMeta(slug))?.difficulty;
    if (m) return m;
    await haveCatalog();
    return (await catalogIndex()).bySlug[slug]?.difficulty || null;
  } catch (e) { return null; }
}

async function haveCatalog() {
  if (await getCatalog()) return true;
  return loadBundledCatalog();
}

function ensureCatalog({ force = false } = {}) {
  if (catalogFetching) return catalogFetching;
  catalogFetching = (async () => {
    try {
      await haveCatalog();
      const cat = await getCatalog();
      if (!force && cat && Date.now() - cat.fetchedAt < CATALOG_MAX_AGE) return;
      catalogStatus = { refreshing: true, done: 0, total: 0, error: null };
      const rows = await fetchCatalog({
        onProgress: (done, total) => { catalogStatus.done = done; catalogStatus.total = total; },
      });
      if (rows.length > 1000) await setCatalog(rows);   // never replace a good catalog with a partial one
    } catch (e) {
      catalogStatus.error = e?.message || String(e);
      console.warn('[lcanki] catalog refresh failed (keeping the current list):', catalogStatus.error);
    } finally {
      catalogStatus.refreshing = false;
      catalogFetching = null;
    }
  })();
  return catalogFetching;
}

/** Everything the model needs, built from local data. */
// Built once and reused while nothing it depends on has changed: opening a
// tab asks for it from several places at once (the ring's strength, Next up,
// Today, the coach), and replaying every attempt each time is what made the
// ICPC view slow to appear. The fingerprint is cheap to read; a grade, a new
// submission, a tag on what tripped you up, a sync or a catalog refresh changes it.
let lsMemo = null;                         // { fp, value }
async function learnerState({ keep = null } = {}) {
  await haveCatalog();
  const cat = await catalogIndex();
  const [cards, rawMeta] = [await getCards(), await getAllMeta()];
  // Codeforces off (the default): nothing from it is read, so the model,
  // Today, the path and the coach are LeetCode only
  const on = await cfOn();
  const cf = on ? await cfIndex() : CF_OFF;
  const cfSubs = on ? (await getCfSubs()).subs : [];
  const cfGrades = on ? await getCfGrades() : {};
  if (!keep) {
    // tags: a small hash of what tripped you up (tagMistake changes neither count)
    // last: the newest rating or submission (counts alone repeat when a card
    // is deleted and a new problem solved)
    let h = 0, sub = 0, tags = 0, last = 0;
    for (const c of Object.values(cards)) {
      h += (c.history?.length || 0); sub += (c.submissions?.length || 0);
      for (const x of c.submissions || []) if (x?.t > last) last = x.t;
      for (const e of c.history || []) {
        if (e?.t > last) last = e.t;
        if (!e?.mistakes && !e?.mistake) continue;
        for (const ch of `${c.slug}:${e.t}:${mistakesOf(e).join(',')};`) tags = (tags * 31 + ch.charCodeAt(0)) | 0;
      }
    }
    const g = Object.values(cfGrades);
    const fp = `${Object.keys(cards).length}:${h}:${sub}:${tags}:${last}:${Object.keys(rawMeta).length}:${cfSubs.length}:${cfSubs.at(-1)?.id ?? ''}:${cat.at}:${cf.at}:${g.length}:${g.reduce((n, x) => n + (x.perceived || 0), 0)}`;
    if (lsMemo?.fp === fp) return lsMemo.value;
    const value = buildLearnerState(cards, rawMeta, cat, cf, cfSubs, null, cfGrades);
    lsMemo = { fp, value };
    return value;
  }
  return buildLearnerState(cards, rawMeta, cat, cf, cfSubs, keep, cfGrades);
}
function buildLearnerState(cards, rawMeta, cat, cf, cfSubs, keep, cfGrades = {}) {
  const metaAll = metaWithCatalog(rawMeta, cat);
  const known = {};
  for (const [slug, m] of Object.entries(metaAll)) {
    if (m.fromCatalog && !cards[slug]) continue;     // only problems you've touched
    known[slug] = {
      slug, title: m.title || cards[slug]?.title || slug, difficulty: m.difficulty,
      acRate: m.acRate ?? cat.bySlug[slug]?.acRate ?? null, tags: tagSlugs(m), similar: m.similar || [],
    };
  }
  const items = { ...cf.bySlug, ...cat.bySlug, ...known };
  // Codeforces practice is evidence too: its ratings are the items' prior
  // difficulty and its tags map onto the same concepts (lib/codeforces.js).
  const all = [...cardsToAttempts(cards, metaAll), ...cfAttempts(cfSubs, cf.bySlug, cfGrades)].sort((a, b) => a.ts - b.ts);
  const attempts = keep ? all.filter(keep) : all;
  return { st: replay(attempts, items), attempts, known, cards, metaAll, cat, cf, cfOn: cf !== CF_OFF };
}

// ---------- Codeforces ----------
// The catalog ships as data/cf-catalog.json and is refreshed weekly; your
// submissions come from user.status for the handle in Options. Both are
// public API calls with no login.
const CF_CATALOG_KEY = 'cfCatalog';
const CF_SUBS_KEY = 'cfSubs';               // { handle, at, subs: [{ id, t, slug, v, c }], error }
const CF_SYNC_MS = 10 * 60e3;
let cfMemo = { at: -1, rows: [], bySlug: {} };
async function cfIndex() {
  let snap = (await chrome.storage.local.get(CF_CATALOG_KEY))[CF_CATALOG_KEY];
  if (!snap) {
    if (cfMemo.at === 0) return cfMemo;
    try { snap = await (await fetch(chrome.runtime.getURL('data/cf-catalog.json'))).json(); snap.fetchedAt = 0; }
    catch (e) { return cfMemo; }
  }
  if (snap.fetchedAt !== cfMemo.at) {
    const rows = parseSnapshot(snap);
    cfMemo = { at: snap.fetchedAt, rows, bySlug: Object.fromEntries(rows.map(r => [r.slug, r])) };
  }
  return cfMemo;
}
async function getCfSubs() { return (await chrome.storage.local.get(CF_SUBS_KEY))[CF_SUBS_KEY] || { handle: null, at: 0, subs: [] }; }
// Codeforces is opt-in (Options → Codeforces): off, nothing is synced or used
const CF_OFF = Object.freeze({ at: 'off', rows: [], bySlug: {} });
async function cfOn() { return (await getSettings()).cfEnabled === true; }
async function cfSubsIfOn() { return (await cfOn()) ? (await getCfSubs()).subs : []; }
const CF_GRADES_KEY = 'cfGrades';          // { [submission id]: { slug, t, seconds, perceived?, starred? } }
async function getCfGrades() { return (await chrome.storage.local.get(CF_GRADES_KEY))[CF_GRADES_KEY] || {}; }

// ---------- watching a Codeforces submission (content/codeforces.js) ----------
// The page tells us you just submitted; we poll your latest submissions
// through the API until that one has a verdict, store it, and tell the tab:
// Accepted brings up the rating card there, anything else a short note. The
// time it took is from when you opened the problem (this sitting) to the
// Accepted. It also syncs at once, so Today, the graph and the tracker
// update without waiting for the next tab.
const CF_WATCH_MS = 3000, CF_WATCH_TRIES = 50;
const cfWatching = new Map();              // tab id -> the submit time being watched
async function watchCf({ tabId, slug, since }) {
  if (tabId == null) return;
  if (cfWatching.get(tabId) === since) return;          // already on it
  cfWatching.set(tabId, since);
  const tell = (m) => { try { chrome.tabs.sendMessage(tabId, m)?.catch?.(() => {}); } catch (e) { /* tab gone */ } };
  const settings = await getSettings();
  if (settings.cfEnabled !== true) { cfWatching.delete(tabId); return; }
  const handle = String(settings.cfHandle || '').trim();
  if (!handle) { tell({ kind: 'cfVerdict', error: 'set your Codeforces handle in the extension’s Options to track verdicts' }); cfWatching.delete(tabId); return; }
  try {
    for (let i = 0; i < CF_WATCH_TRIES; i++) {
      await new Promise(r => setTimeout(r, i ? CF_WATCH_MS : 1500));
      if (cfWatching.get(tabId) !== since) return;        // a newer submission took over
      let raw;
      try { raw = await fetchCfStatus(handle, 1, 10); } catch (e) { continue; }
      const mine = raw.filter(x => x.problem?.contestId && x.creationTimeSeconds * 1000 >= since - 30e3
        && (!slug || cfSlug(x.problem.contestId, x.problem.index) === slug));
      if (!mine.length) continue;
      const sub = mine.sort((a, b) => b.creationTimeSeconds - a.creationTimeSeconds)[0];
      if (!sub.verdict || sub.verdict === 'TESTING') { tell({ kind: 'cfWatching', test: sub.passedTestCount ? sub.passedTestCount + 1 : null }); continue; }
      // final: store it with the rest
      const st = await getCfSubs();
      const sameHandle = !st.handle || st.handle.toLowerCase() === handle.toLowerCase();
      await chrome.storage.local.set({ [CF_SUBS_KEY]: { ...st, handle, subs: mergeSubs(sameHandle ? st.subs : [], compactSubs(raw)) } });
      const s2 = cfSlug(sub.problem.contestId, sub.problem.index);
      const row = (await cfIndex()).bySlug[s2];
      const t = sub.creationTimeSeconds * 1000;
      let seconds = null;
      const opened = (await chrome.storage.local.get('cfOpened')).cfOpened?.[s2];
      if (opened && t > opened.at && t - opened.at < 8 * 3600e3) seconds = Math.round((t - opened.at) / 1000);
      if (sub.verdict === 'OK') {
        const grades = await getCfGrades();
        grades[sub.id] = { ...(grades[sub.id] || {}), slug: s2, t, seconds };
        await chrome.storage.local.set({ [CF_GRADES_KEY]: grades });
      }
      tell({ kind: 'cfVerdict', slug: s2, verdict: sub.verdict, test: (sub.passedTestCount ?? 0) + 1, submissionId: sub.id,
             title: row?.title || sub.problem.name, rating: row?.rating ?? sub.problem.rating ?? null,
             minutes: seconds != null ? Math.max(1, Math.round(seconds / 60)) : null });
      if (sub.verdict === 'OK') {
        setTimeout(() => { cfTrack().catch(() => {}); coachRefresh().catch(() => {}); }, 0);
      }
      return;
    }
    tell({ kind: 'cfVerdict', error: 'no verdict yet: it will show up at the next sync' });
  } finally {
    if (cfWatching.get(tabId) === since) cfWatching.delete(tabId);
  }
}

// how hard it felt (1–4) and the star, from the rating card on Codeforces
async function cfGrade({ submissionId, slug, perceived, starred }) {
  if (submissionId == null) return { ok: false, error: 'no submission' };
  const grades = await getCfGrades();
  const g = { ...(grades[submissionId] || { slug, t: Date.now(), seconds: null }) };
  if ([1, 2, 3, 4].includes(Number(perceived))) g.perceived = Number(perceived);
  if (typeof starred === 'boolean') g.starred = starred;
  grades[submissionId] = g;
  await chrome.storage.local.set({ [CF_GRADES_KEY]: grades });
  return { ok: true };
}

let cfSyncing = null;
function cfSync({ force = false } = {}) {
  return cfSyncing ||= (async () => {
    try {
      const settings = await getSettings();
      if (settings.cfEnabled !== true) return { ok: true, off: true, handle: null, count: 0 };
      const handle = String(settings.cfHandle || '').trim();
      let st = await getCfSubs();
      if (!handle) return { ok: true, handle: null, count: 0 };
      if (st.handle?.toLowerCase() !== handle.toLowerCase()) st = { handle, at: 0, subs: [] };   // new handle: start over
      if (!force && Date.now() - st.at < CF_SYNC_MS) return { ok: true, handle, count: st.subs.length, at: st.at };
      try {
        // first sync takes everything; after that the newest 200 are plenty between syncs
        const fresh = compactSubs(await fetchCfStatus(handle, 1, st.subs.length ? 200 : 10000));
        const before = st.subs.length;
        st = { handle, at: Date.now(), subs: mergeSubs(st.subs, fresh), error: null };
        if (st.subs.length > before && before) setTimeout(() => coachRefresh().catch(() => {}), 0);
        if (st.subs.length > before) setTimeout(() => cfTrack().catch((e) => console.warn('[lcanki] codeforces tracker', e)), 0);
      } catch (e) {
        st = { ...st, handle, at: Date.now(), error: e?.message || String(e) };
      }
      await chrome.storage.local.set({ [CF_SUBS_KEY]: st });
      ensureCfCatalog();
      return { ok: !st.error, handle, count: st.subs.length, at: st.at, error: st.error || null };
    } finally {
      cfSyncing = null;
    }
  })();
}

let cfCatalogFetching = null;
function ensureCfCatalog({ force = false } = {}) {
  return cfCatalogFetching ||= (async () => {
    try {
      const cur = (await chrome.storage.local.get(CF_CATALOG_KEY))[CF_CATALOG_KEY];
      if (!force && cur && Date.now() - cur.fetchedAt < CATALOG_MAX_AGE) return;
      const snap = await fetchCfCatalog();
      if (snap.rows.length > 5000) await chrome.storage.local.set({ [CF_CATALOG_KEY]: snap });
    } catch (e) {
      console.warn('[lcanki] Codeforces catalog refresh failed (keeping the current one):', e?.message || e);
    } finally {
      cfCatalogFetching = null;
    }
  })();
}

// ---------- ICPC curriculum + daily set ----------
// lib/curriculum.js: units in an order that builds, done after enough clean
// solves in their band (from either site), and a daily set of `dailyCount`
// problems: your current units, one stretch, and one review (the sister for
// your biggest Due-now area). The set is made once per day and kept, so it
// doesn't reshuffle every time a tab opens; ✓ marks what you've solved since.
const DAILY_KEY = 'dailySet';           // { day, n, made, items }
const DAILY_LOG_KEY = 'dailyLog';       // { [day]: { n, done } }
// problems you never want picked (✕ on Today): { [slug]: { t, title } }. Today,
// the coach's shortlist, the graph's unit picks, the review sisters and the
// topic suggestions all skip them.
const HIDDEN_KEY = 'hiddenProblems';
async function getHidden() { return (await chrome.storage.local.get(HIDDEN_KEY))[HIDDEN_KEY] || {}; }

/** A problem in curriculum terms, or null. */
function curriculumItem(slug, cat, cf) {
  if (isCf(slug)) {
    const r = cf.bySlug[slug];
    return r ? { slug, site: 'codeforces', rating: r.rating, cfTags: r.tags, concepts: r.concepts, title: r.title, solved: r.solved, url: cfUrl(slug) } : null;
  }
  const r = cat.bySlug[slug];
  return r ? { slug, site: 'leetcode', rating: lcRating(r), lcTags: r.tags || [], title: r.title || slug, difficulty: r.difficulty,
               acRate: r.acRate, paid: r.paid, url: `https://leetcode.com/problems/${slug}/` } : null;
}

// The curriculum starts from scratch: units only count solves from its start
// day on (settings.icpcSince, the day you first saw it unless you change it
// in Options), so a long LeetCode history doesn't tick units off for you.
async function icpcSince() {
  const st = await getSettings();
  if (Number.isFinite(st.icpcSince)) return st.icpcSince;
  const d = new Date(); d.setHours(0, 0, 0, 0);
  await setSettings({ icpcSince: d.getTime() });
  return d.getTime();
}

async function curriculumInputs() {
  await cfIndex();
  const [ls, since] = [await learnerState(), await icpcSince()];
  const solves = [];
  for (const a of ls.attempts) {
    if (!a.correct || !(a.ts >= since) || cleanScore(a) < COVER_MIN) continue;
    const p = curriculumItem(a.slug, ls.cat, ls.cf);
    if (p) solves.push({ ...p, t: a.ts });
  }
  return { ...ls, solves, since, units: unitsFor({ codeforces: ls.cfOn }), hidden: new Set(Object.keys(await getHidden())) };
}

function dailyPool(ls, exclude) {
  const tried = new Set([...ls.attempts.map(a => a.slug), ...Object.keys(ls.cards), ...(ls.hidden || []), ...exclude]);
  const pool = [];
  for (const r of ls.cf.rows) if (!tried.has(r.slug)) pool.push(curriculumItem(r.slug, ls.cat, ls.cf));
  for (const r of ls.cat.rows) if (!r.paid && !tried.has(r.slug)) pool.push(curriculumItem(r.slug, ls.cat, ls.cf));
  return pool.filter(Boolean);
}

const predictItem = (st, p, now) => {
  try { return predict(st, { slug: p.slug, tags: p.site === 'codeforces' ? p.concepts : p.lcTags }, now).p; } catch (e) { return 0.5; }
};

async function reviewPick(ls, skip = new Set()) {
  try {
    // the area whose sister clears the most for the least risk: a day's
    // review should be a likely solve, not the 30% Hard of the biggest area
    const fams = ((await getDueList()).families || []).filter(x => x.sister && !skip.has(x.sister.slug) && !ls.hidden?.has(x.sister.slug));
    const value = (x) => Math.min(x.sister.covers ?? x.cards.length, 5) / 5 - 1.5 * Math.abs((x.sister.p ?? 0.5) - 0.65);
    const f = fams.sort((a, b) => value(b) - value(a))[0];
    if (!f) return null;
    const p = curriculumItem(f.sister.slug, ls.cat, ls.cf);
    return p && { ...p, area: f.label, covers: f.sister.covers ?? f.cards.length, p: f.sister.p };
  } catch (e) { return null; }
}

// Today's ✓: an Accepted since the set was made (a minute's grace). Not the
// model's idea of a solve: after a peek at the editorial the model counts a
// miss (attemptCorrect), but you still did today's problem, and an Accepted
// you never rated (still waiting in pendingProblems) is done too.
// Every dated Accepted, as [slug, t] (the calendar counts these per day too).
function acceptedEvents(ls, pend) {
  const out = [];
  const ac = (x) => /accepted/i.test(x?.status || '');
  for (const a of ls.attempts) if (a.correct && a.ts > 1) out.push([a.slug, a.ts]);
  for (const c of Object.values(ls.cards)) for (const x of c.submissions || []) if (!x.undated && ac(x)) out.push([c.slug, x.t]);
  for (const [slug, p] of Object.entries(pend)) for (const x of p.submissions || []) if (!x.undated && ac(x)) out.push([slug, x.t]);
  return out;
}
function acceptedSince(ls, pend, from) {
  const done = new Map();
  for (const [slug, t] of acceptedEvents(ls, pend)) if (t >= from && !(done.get(slug) <= t)) done.set(slug, t);
  return done;
}

// ✕ on Today: never pick this problem again. One in today's set is swapped for
// another of the same kind (one with nothing to swap in just leaves the set);
// hide: false undoes it, and puts it back where it was if that's still the
// last thing you hid.
async function hideProblem({ slug, title = null, hide = true }) {
  if (!slug) return { ok: false, error: 'no problem' };
  const hidden = await getHidden();
  const saved = (await chrome.storage.local.get(DAILY_KEY))[DAILY_KEY];
  if (hide) {
    hidden[slug] = { t: Date.now(), title: title || hidden[slug]?.title || slug };
    await chrome.storage.local.set({ [HIDDEN_KEY]: hidden });
    const idx = saved?.day === todayKey() ? saved.items.findIndex(x => x.slug === slug) : -1;
    if (idx < 0) return { ok: true, ...(await getToday()) };
    const old = saved.items[idx];
    await getToday({ swap: slug });
    const after = (await chrome.storage.local.get(DAILY_KEY))[DAILY_KEY];
    const still = after.items.some(x => x.slug === slug);
    const by = still ? null : after.items[idx]?.slug ?? null;
    if (still) after.items = after.items.filter(x => x.slug !== slug);
    after.undo = { slug, item: old, idx, by };
    await chrome.storage.local.set({ [DAILY_KEY]: after });
    return { ok: true, ...(await getToday()) };
  }
  delete hidden[slug];
  await chrome.storage.local.set({ [HIDDEN_KEY]: hidden });
  const u = saved?.undo;
  if (u?.slug === slug && saved.day === todayKey() && !saved.items.some(x => x.slug === slug)) {
    if (u.by) { const i = saved.items.findIndex(x => x.slug === u.by); if (i >= 0) saved.items[i] = u.item; }
    else saved.items.splice(Math.min(u.idx, saved.items.length), 0, u.item);
    saved.swapped = (saved.swapped || []).filter(s => s !== slug);
    delete saved.undo;
    await chrome.storage.local.set({ [DAILY_KEY]: saved });
  }
  return { ok: true, ...(await getToday()) };
}

async function getToday({ swap = null } = {}) {
  cfSync().catch(() => {});
  const n = Math.max(2, Math.min(DAILY_MAX, Number((await getSettings()).dailyCount) || 4));
  const day = todayKey();
  const ls = await curriculumInputs();
  const coach = await getCoach();
  const state = curriculumState(ls.solves, curOpts(ls, coach?.plan));
  const now = Date.now();
  coachRefresh().catch(() => {});           // throttled; re-plans when there's something new
  let saved = (await chrome.storage.local.get(DAILY_KEY))[DAILY_KEY];
  const pend = await getPending();
  const seed = [...`${day}:${swap || ''}`].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 11);
  const rng = mulberry32(seed);
  // remade when the day, the path's start or the sites change (a set from
  // before the Codeforces switch was made with both sites)
  if (!saved || saved.day !== day || saved.since !== ls.since || (saved.cf ?? true) !== ls.cfOn) {
    const review = await reviewPick(ls);
    let items = pickDaily({ state, pool: dailyPool(ls, []), pOf: (p) => predictItem(ls.st, p, now), review, n, rng });
    items = withCoachPicks(items, coach?.plan, ls, n, now);
    saved = { day, n, since: ls.since, cf: ls.cfOn, made: now, items, coachAt: coach?.plan?.at ?? null };
  } else if (saved.n !== n) {
    // − / + on Today: keep the set, and what you've done in it. Fewer drops
    // unfinished problems from the end (never a solved one); more adds new
    // ones, learn problems first.
    const solvedNow = acceptedSince(ls, pend, saved.made - 60e3);
    const items = [...saved.items];
    for (let i = items.length - 1; i >= 0 && items.length > n; i--) if (!solvedNow.has(items[i].slug)) items.splice(i, 1);
    if (items.length < n) {
      const have = new Set([...items.map(x => x.slug), ...(saved.swapped || [])]);
      // as many as are missing, +2 for the stretch and review slots (they sort last, so learn problems go in first)
      const more = pickDaily({ state, pool: dailyPool(ls, [...have]), pOf: (p) => predictItem(ls.st, p, now), review: null, n: n - items.length + 2, rng });
      const order = { learn: 0, stretch: 1, review: 2 };
      items.push(...more.sort((a, b) => order[a.slot] - order[b.slot]).slice(0, n - items.length));
    }
    saved = { ...saved, n, items };
  } else if (swap) {
    // swap one: same kind of slot, anything not already in the set
    const i = saved.items.findIndex(x => x.slug === swap);
    if (i >= 0) {
      const old = saved.items[i];
      const keep = new Set([...saved.items.map(x => x.slug), ...(saved.swapped || [])]);
      let next = null;
      if (old.slot === 'review' && old.area) next = await reviewPick(ls, keep);
      if (!next) {
        const st1 = old.unit ? { ...state, current: [old.unit] } : state;
        const cands = pickDaily({ state: st1, pool: dailyPool(ls, [...keep]), pOf: (p) => predictItem(ls.st, p, now),
                                  review: null, n: 4, rng });
        next = cands.find(x => x.slot === old.slot) || cands[0] || null;
      }
      if (next) {
        saved.items[i] = { ...next, slot: old.slot, unit: next.unit ?? old.unit };
        saved.swapped = [...(saved.swapped || []), swap];
      }
    }
  }
  // a newer plan than the one this set was made with: its picks replace what you haven't done yet
  if (coach?.plan && coach.plan.at !== saved.coachAt) {
    const solvedNow = acceptedSince(ls, pend, saved.made - 60e3);
    const doneItems = saved.items.filter(x => solvedNow.has(x.slug));
    const rest = withCoachPicks(saved.items.filter(x => !solvedNow.has(x.slug)), coach.plan, ls, n - doneItems.length, now, doneItems);
    saved = { ...saved, items: [...doneItems, ...rest], coachAt: coach.plan.at };
  }
  await chrome.storage.local.set({ [DAILY_KEY]: saved });
  // ✓ = Accepted since the set was made (a Codeforces solve shows after its next sync)
  const solvedAt = acceptedSince(ls, pend, saved.made - 60e3);
  const labelOf = (k) => state.units.find(u => u.key === k)?.label ?? UNIT_BY_KEY[k]?.label ?? null;
  const items = saved.items.map(x => ({ ...x, done: solvedAt.has(x.slug), unitLabel: x.unit ? labelOf(x.unit) : null }));
  const done = items.filter(x => x.done).length;
  // What you solved each day: every Accepted on any problem (peeked or not,
  // rated or not), as day → Map(slug → its latest Accepted that day).
  const solvedOn = new Map();
  for (const [slug, t] of acceptedEvents(ls, pend).sort((a, b) => a[1] - b[1])) {
    const k = dayKeyMs(t);
    if (!solvedOn.has(k)) solvedOn.set(k, new Map());
    solvedOn.get(k).set(slug, t);          // a Map keeps first-solved order; the time becomes the latest
  }
  // Each day's set, kept with its problems: a set finished after you last
  // opened a tab that day still reads finished (the log used to freeze at
  // whatever the last new tab saw).
  const log = (await chrome.storage.local.get(DAILY_LOG_KEY))[DAILY_LOG_KEY] || {};
  const slugs = items.map(x => x.slug);
  if (!log[day] || log[day].done !== done || log[day].n !== items.length || log[day].made !== saved.made
      || String(log[day].slugs) !== String(slugs)) {
    log[day] = { n: items.length, done, made: saved.made, slugs };
    await chrome.storage.local.set({ [DAILY_LOG_KEY]: log });
  }
  const setDone = (k) => {
    const e = log[k];
    if (!e?.n) return null;
    if (!e.slugs) return e.done;           // logged before sets kept their problems
    const that = solvedOn.get(k);
    return e.slugs.filter(sl => (that?.get(sl) ?? -1) >= e.made - 60e3).length;
  };
  // Streak: days in a row you solved at least one problem. Today joins it
  // with your first solve; until then it runs to yesterday.
  const solvedDay = (k) => (solvedOn.get(k)?.size || 0) > 0;
  let streak = 0;
  for (let d = new Date(); ; d.setDate(d.getDate() - 1)) {
    const k = dayKeyMs(d.getTime());
    if (solvedDay(k)) streak++;
    else if (k !== day) break;
    if (streak > 3650) break;
  }
  const dayBefore = (k) => { const d = new Date(`${k}T12:00`); d.setDate(d.getDate() - 1); return dayKeyMs(d.getTime()); };
  let longest = 0;
  const runTo = {};
  for (const k of [...solvedOn.keys()].sort()) {
    runTo[k] = (runTo[dayBefore(k)] || 0) + 1;
    longest = Math.max(longest, runTo[k]);
  }
  // the calendar, last 16 weeks: problems solved each day (names for the
  // hover, at most 12), and how much of that day's set you did
  const titleOf = (sl) => ls.cards[sl]?.title || ls.cat.bySlug[sl]?.title || ls.cf.bySlug?.[sl]?.title || pend[sl]?.title || sl;
  const history = lastNDayKeys(16 * 7).map(k => {
    const that = solvedOn.get(k), e = log[k], sd = setDone(k);
    return { day: k, solved: that?.size ?? 0, titles: that ? [...that.keys()].slice(0, 12).map(titleOf) : [],
             n: e?.n ?? 0, done: sd ?? 0, frac: e?.n ? Math.min(1, (sd ?? 0) / e.n) : null };
  });
  // problems solved (either site) in the last 7 days
  const weekAgo = now - 7 * 864e5;
  const weekSolved = new Set(acceptedEvents(ls, pend).filter(([, t]) => t >= weekAgo).map(([sl]) => sl)).size;
  return {
    ok: true, day, n, items, done, streak, longest: Math.max(longest, streak), history, weekSolved, since: ls.since,
    current: state.current.map(k => ({ key: k, label: state.units.find(u => u.key === k)?.label || k })),
    units: state.units.map(u => ({ key: u.key, label: u.label, short: u.short, topic: u.topic, band: u.band, after: u.after,
                                   n: u.n, top: u.top, need: u.need, done: u.done, open: u.open, last: u.last,
                                   drill: !!u.drill, why: u.why || null, solved: u.solved })),
    topics: ICPC_TOPICS,
    accuracy: accuracy(ls.attempts, { now }),
    coach: { ...(await coachSummary(coach)), links: coachLinks(ls, items) },
  };
}

// Problem names the coach may mention (today's set, your recent attempts) →
// where to open them, so its note and weak spots link to the problems.
function coachLinks(ls, items) {
  const links = {};
  for (const a of ls.attempts.slice(-60)) {
    const p = curriculumItem(a.slug, ls.cat, ls.cf);
    if (p?.title) links[p.title] = p.site === 'leetcode' ? normalizeProblemUrl(ls.cards[a.slug]?.lastUrl || p.url) : p.url;
  }
  for (const it of items) if (it.title && it.url) links[it.title] = it.url;
  return links;
}

// ---------- the ICPC coach (Claude, through your claude CLI) ----------
// lib/coach.js: after solves, at most every COACH_MIN_GAP_MS, Claude gets a
// summary of the curriculum and your recent attempts and sends back a plan
// (focus, solve targets, drill branches, today's picks, a note). It runs on
// your own Claude Code through a local helper (native/coach-host.mjs, set up
// by native/install.sh); without the helper, the curriculum runs on its own
// rules as before.
const COACH_KEY = 'coachPlan';            // { plan, at, tried, attemptsSeen, error, errorAt, model }
const HELPER_KEY = 'coachHelper';         // { ok, version, error, at }: is the helper installed and working?
async function getCoach() { return (await chrome.storage.local.get(COACH_KEY))[COACH_KEY] || null; }
async function getHelper() { return (await chrome.storage.local.get(HELPER_KEY))[HELPER_KEY] || null; }

// one request to the helper; it keeps the worker alive while claude thinks
function askHelper(msg, timeoutMs = 6 * 60e3) {
  return new Promise((resolve) => {
    let port = null, done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { port?.disconnect(); } catch (e) { /* already gone */ }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'the coach took too long to answer' }), timeoutMs);
    try { port = chrome.runtime.connectNative(COACH_HOST); }
    catch (e) { finish({ ok: false, error: helperError(e?.message), helper: false }); return; }
    port.onMessage.addListener((m) => finish(m || { ok: false, error: 'the coach helper sent nothing back' }));
    port.onDisconnect.addListener(() => finish({ ok: false, error: helperError(chrome.runtime.lastError?.message || 'disconnected'), helper: false }));
    port.postMessage(msg);
  });
}

async function pingHelper() {
  const r = await askHelper({ type: 'ping' }, 30e3);
  const st = { ok: !!r.ok, version: r.version || null, error: r.ok ? null : r.error, at: Date.now() };
  await chrome.storage.local.set({ [HELPER_KEY]: st });
  return st;
}
// (a drill whose unit no longer exists, after the curriculum changed, is dropped)
const planOpts = (plan, units) => (plan ? { drills: (plan.drills || []).filter(d => units.some(u => u.key === d.after?.[0])), need: plan.need || {}, focus: plan.focus || [] } : {});
// curriculumState's options: the units for the sites you use, and the coach's plan
const curOpts = (ls, plan) => ({ ...planOpts(plan, ls.units), units: ls.units });

// today's set with the coach's picks in front: they replace the rule-picked
// items one for one, and the rule picks fill whatever it didn't cover
function withCoachPicks(items, plan, ls, n, now, keep = []) {
  if (!plan?.picks?.length || n <= 0) return items.slice(0, Math.max(0, n));
  const tried = new Set([...ls.attempts.map(a => a.slug), ...keep.map(x => x.slug), ...(ls.hidden || [])]);
  const picked = [];
  for (const pk of plan.picks) {
    if (picked.length >= n || tried.has(pk.id) || picked.some(x => x.slug === pk.id)) continue;
    const p = curriculumItem(pk.id, ls.cat, ls.cf);
    if (!p) continue;
    const unit = [...(plan.drills || []), ...ls.units].find(u => inUnit(u, p))?.key ?? null;
    picked.push({ ...p, slot: pk.slot, unit, p: predictItem(ls.st, p, now), coach: true });
  }
  // each pick takes the place of a rule pick of the same kind, so the set
  // keeps its shape (the stretch and the backlog review stay unless replaced);
  // a pick the rules had chosen too just takes its own place
  const fill = [...items];
  for (const pk of picked) {
    let i = fill.findIndex(x => x.slug === pk.slug);
    if (i < 0) i = fill.findIndex(x => x.slot === pk.slot);
    if (i < 0) i = fill.findIndex(x => x.slot === 'learn');
    if (i >= 0) fill.splice(i, 1);
  }
  const order = { learn: 0, stretch: 1, review: 2 };
  return [...picked, ...fill].slice(0, Math.max(0, n)).sort((a, b) => order[a.slot] - order[b.slot]);
}

let knownTagsMemo = null;
function knownTags(ls) {
  if (knownTagsMemo && knownTagsMemo.at === `${ls.cf.at}:${ls.cat.at}`) return knownTagsMemo;
  const cfTags = new Set(), lcTags = new Set();
  for (const r of ls.cf.rows) for (const t of r.tags) cfTags.add(t);
  for (const r of ls.cat.rows) for (const t of r.tags || []) lcTags.add(t);
  return (knownTagsMemo = { at: `${ls.cf.at}:${ls.cat.at}`, cfTags, lcTags });
}

let coaching = null, coachCalling = false;   // coachCalling: a request to Claude is out
function coachRefresh({ force = false } = {}) {
  return coaching ||= (async () => {
    try { return await runCoach(force); }
    finally { coaching = null; }
  })();
}

async function runCoach(force) {
  const settings = await getSettings();
  if (settings.coachEnabled === false) return { ok: false, off: true };
  let helper = await getHelper();
  if (!helper || (!helper.ok && (force || Date.now() - helper.at > 3600e3))) helper = await pingHelper();
  if (!helper.ok) return { ok: false, error: helper.error, helper: false };
  const prev = await getCoach();
  const now = Date.now();
  // the cheap check first: most calls (every tab) stop here without building anything
  if (!force && prev && now - (prev.tried || 0) < COACH_MIN_GAP_MS) return { ok: true, skipped: 'too soon' };
  const ls = await curriculumInputs();
  if (!force && prev?.plan && prev.attemptsSeen === ls.attempts.length) return { ok: true, skipped: 'nothing new' };
  await chrome.storage.local.set({ [COACH_KEY]: { ...(prev || {}), tried: now } });   // one try per gap, even if it fails
  const plan = prev?.plan || null;
  const state = curriculumState(ls.solves, curOpts(ls, plan));
  const n = Math.max(2, Math.min(DAILY_MAX, Number(settings.dailyCount) || 4));

  // the shortlist: for the units in play, the unseen problems nearest a ~65% chance
  const inPlay = state.units.filter(u => u.open && !u.done)
    .sort((a, b) => (state.current.includes(b.key) ? 1 : 0) - (state.current.includes(a.key) ? 1 : 0)).slice(0, 6);
  const pool = dailyPool(ls, []);
  const candidates = [];
  for (const u of inPlay) {
    const best = pool.filter(p => inUnit(u, p) && !candidates.some(c => c.id === p.slug))
      .map(p => ({ p, prob: predictItem(ls.st, p, now) }))
      .sort((a, b) => Math.abs(a.prob - LEARN_P) - Math.abs(b.prob - LEARN_P)).slice(0, 7);
    for (const { p, prob } of best) {
      candidates.push({ id: p.slug, title: p.title, site: p.site, rating: p.rating, difficulty: p.difficulty,
                        tags: p.site === 'codeforces' ? p.cfTags : p.lcTags, unit: u.key, p: prob });
    }
  }
  // recent attempts in curriculum terms, newest last
  const recent = ls.attempts.filter(a => a.ts > 1).slice(-40).map(a => {
    const p = curriculumItem(a.slug, ls.cat, ls.cf);
    return { title: p?.title || a.slug, site: p?.site || 'leetcode', rating: p?.rating ?? null, difficulty: p?.difficulty,
             tags: p ? (p.site === 'codeforces' ? p.cfTags : p.lcTags) : a.tags, correct: a.correct,
             // Accepted, even after a peek (the model calls that a miss; the coach shouldn't read it as giving up)
             accepted: !!a.correct || /accepted/i.test(a.verdict || ''), fails: a.fails,
             failedRuns: a.failedRuns, seconds: a.seconds, felt: a.perceived ?? null, peeked: !!a.factors?.peeked,
             hints: a.factors?.hints || a.hints || 0, mistakes: mistakesOf(a).map(k => MISTAKE_BY_KEY[k].label), t: a.ts };
  });
  const today = (await chrome.storage.local.get(DAILY_KEY))[DAILY_KEY];
  const input = coachInput({ state, attempts: recent, mastery: mastery(ls.st), plan, candidates,
                             today: today?.day === todayKey() ? today.items : [], n, since: ls.since, now, codeforces: ls.cfOn,
                             accuracy: accuracy(ls.attempts, { now }) });
  coachCalling = true;
  try {
    const r = await askHelper(coachMessage(input, coachModelOf(settings.coachModel), { codeforces: ls.cfOn }));
    if (!r.ok) {
      if (r.helper === false) await chrome.storage.local.set({ [HELPER_KEY]: { ok: false, error: r.error, at: Date.now() } });
      throw new Error(r.error || 'the coach couldn’t answer');
    }
    const { cfTags, lcTags } = knownTags(ls);
    const v = validatePlan(r.plan, { cfTags, lcTags, candidateIds: new Set(candidates.map(c => c.id)), prevDrills: plan?.drills || [], n, now, units: ls.units });
    await chrome.storage.local.set({ [COACH_KEY]: { plan: v, at: now, tried: now, attemptsSeen: ls.attempts.length, error: null, model: r.model || null } });
    return { ok: true, plan: v };
  } catch (e) {
    await chrome.storage.local.set({ [COACH_KEY]: { ...(prev || {}), tried: now, error: e.message, errorAt: now } });
    return { ok: false, error: e.message };
  } finally {
    coachCalling = false;
  }
}

async function coachSummary(coach) {
  const st = await getSettings();
  const helper = await getHelper();
  if (!helper && st.coachEnabled !== false) pingHelper().catch(() => {});   // first look: is the helper there?
  const on = st.coachEnabled !== false && !!helper?.ok;
  const p = coach?.plan;
  return { on, enabled: st.coachEnabled !== false, helper: helper ? { ok: helper.ok, error: helper.error, version: helper.version } : null,
           model: coach?.model || null, at: p?.at ?? null, note: p?.note || null, weaknesses: p?.weaknesses || [], focus: p?.focus || [],
           need: p?.needList || [], error: coach?.error && (!p || coach.errorAt > p.at) ? coach.error : null,
           busy: coachCalling };
}

// A few problems to try in one unit (clicking it on the graph). Consistent:
// today's problem for that unit comes first, then a list made once per day
// (aimed at a ~65% chance, ties broken by id) that only changes as you
// solve what's on it. It used to re-rank on every click, so the "next"
// implementation problem jumped around and didn't match Today.
const UNIT_PICKS_KEY = 'unitPicks';     // { day, byUnit: { [unit]: [slugs] } }
async function getUnitPicks(key, k = 3) {
  const unit = UNIT_BY_KEY[key];
  if (!unit) return { ok: false, error: 'no such unit' };
  const ls = await curriculumInputs();
  const day = todayKey(), now = Date.now();
  const tried = new Set([...ls.attempts.map(a => a.slug), ...Object.keys(ls.cards)]);
  const daily = (await chrome.storage.local.get(DAILY_KEY))[DAILY_KEY];
  const todays = daily?.day === day ? daily.items.filter(x => x.unit === key && !tried.has(x.slug)).map(x => x.slug) : [];
  let store = (await chrome.storage.local.get(UNIT_PICKS_KEY))[UNIT_PICKS_KEY];
  if (!store || store.day !== day || (store.cf ?? true) !== ls.cfOn) store = { day, cf: ls.cfOn, byUnit: {} };
  let kept = (store.byUnit[key] || []).filter(sl => !tried.has(sl) && !todays.includes(sl) && curriculumItem(sl, ls.cat, ls.cf));
  if (todays.length + kept.length < k) {
    const ranked = dailyPool(ls, [...todays, ...kept])
      .filter(p => inUnit(unit, p))
      .map(p => ({ slug: p.slug, gap: Math.abs(predictItem(ls.st, p, now) - LEARN_P) }))
      .sort((a, b) => a.gap - b.gap || (a.slug < b.slug ? -1 : 1));
    for (const r of ranked) { if (todays.length + kept.length >= k) break; kept.push(r.slug); }
    store.byUnit[key] = kept;
    await chrome.storage.local.set({ [UNIT_PICKS_KEY]: store });
  }
  const recs = [...todays.map(sl => [sl, true]), ...kept.map(sl => [sl, false])].slice(0, k).map(([sl, today]) => {
    const p = curriculumItem(sl, ls.cat, ls.cf);
    return p && { slug: sl, title: p.title, url: p.url, p: predictItem(ls.st, p, now), site: p.site, today,
                  difficulty: p.site === 'codeforces' ? `Codeforces ${p.rating}` : `LeetCode ${p.difficulty}` };
  }).filter(Boolean);
  return { ok: true, unit: { key, label: unit.label }, recs };
}

// ---------- Codeforces in the tracker repo ----------
// lib/cf-tracker.js: codeforces/README.md (a dashboard over all your
// history) and a folder per problem solved since Codeforces joined the
// tracker (README, meta.json, and the accepted code when the submission page
// can be read). The first run only records where history starts, so it
// doesn't fetch hundreds of old submission pages for their code. Commits are
// queued, a few problems each, after a sync brings in new submissions.
const CF_TRACK_KEY = 'cfTracker';        // { baseline (submission id), folders: [slugs], lastId }
const CF_PER_COMMIT = 12;
let cfTrackQueue = Promise.resolve();
function cfTrack() {
  const run = () => doCfTrack();
  cfTrackQueue = cfTrackQueue.then(run, run);
  return cfTrackQueue;
}
async function fetchCfSource(slug, id) {
  const url = submissionUrl(slug, id);
  if (!url) return null;
  const res = await fetch(url, { credentials: 'include' });   // your own submission: your login can see it
  if (!res.ok) return null;
  return parseSubmissionSource(await res.text());
}
async function doCfTrack() {
  const settings = await getSettings();
  if (!settings.syncEnabled || !settings.githubToken || !settings.githubRepo) return { ok: false, off: true };
  if (settings.cfEnabled !== true) return { ok: true, skipped: 'Codeforces is off' };
  const { subs } = await getCfSubs();
  if (!subs.length) return { ok: true, skipped: 'no submissions' };
  const maxId = subs.reduce((m, x) => Math.max(m, x.id), 0);
  let tr = (await chrome.storage.local.get(CF_TRACK_KEY))[CF_TRACK_KEY];
  if (!tr) tr = { baseline: maxId, folders: [], lastId: 0 };
  const folders = new Set(tr.folders);
  const todo = [...new Set(subs.filter(x => x.v === 'OK' && x.id > tr.baseline).map(x => x.slug))]
    .filter(sl => !folders.has(sl)).slice(0, CF_PER_COMMIT);
  if (!todo.length && tr.lastId === maxId) return { ok: true, skipped: 'nothing new' };
  const cf = await cfIndex();
  const files = [];
  for (const sl of todo) {
    const sum = problemSummary(sl, subs);
    let source = null;
    try { source = sum.ok ? await fetchCfSource(sl, sum.ok.id) : null; } catch (e) { source = null; }
    files.push(...cfProblemFiles(cf.bySlug[sl] || { slug: sl, title: sl }, sum, { source, ext: langExt(sum.ok?.l) }));
    if (todo.length > 1) await new Promise(r => setTimeout(r, 1200));   // gentle on codeforces.com
  }
  todo.forEach(sl => folders.add(sl));
  let curriculum = null;
  try {
    const ls = await curriculumInputs();
    const state = curriculumState(ls.solves, curOpts(ls, (await getCoach())?.plan));
    const core = state.units.filter(u => !u.drill);
    curriculum = { done: core.filter(u => u.done).length, total: core.length,
                   current: state.current.map(k => state.units.find(u => u.key === k)?.short || k) };
  } catch (e) { curriculum = null; }
  files.push({ path: 'codeforces/README.md', content: cfDashboard(subs, cf.bySlug, { curriculum, folders }) });
  files.push({ path: 'README.md', content: await renderReadme() });
  const message = todo.length === 1 ? `codeforces/${todo[0].replace(/^cf-/, '')}: solved`
    : todo.length ? `codeforces: ${todo.length} solved` : 'codeforces: dashboard';
  const r = await commitWithRetry({ token: settings.githubToken, repo: settings.githubRepo, message, files });
  if (r.ok) {
    await chrome.storage.local.set({ [CF_TRACK_KEY]: { baseline: tr.baseline, folders: [...folders], lastId: maxId } });
    // more left from a burst of solves: the next batch
    const left = subs.some(x => x.v === 'OK' && x.id > tr.baseline && !folders.has(x.slug));
    if (left) setTimeout(() => cfTrack().catch(() => {}), 2000);
  }
  return r.ok ? { ok: true, committed: todo.length } : { ok: false, error: r.error };
}

async function getCfState() {
  const st = await getCfSubs();
  const handle = String((await getSettings()).cfHandle || '').trim() || null;
  return { ok: true, handle, synced: st.handle, at: st.at || null, error: st.error || null,
           submissions: st.subs.length, solved: Object.keys(cfSolved(st.subs)).length };
}

// Every dated solve: Accepted submissions and graded attempts that counted.
function solveTimes(c) {
  return [
    ...(c.history ?? []).filter(h => attemptCorrect(h)).map(h => h.t),
    ...(c.submissions ?? []).filter(x => !x.undated && /accepted/i.test(x.status)).map(x => x.t),
  ].filter(Number.isFinite);
}

function firstSolvedAt(c) {
  const ts = [
    ...(c.history ?? []).filter(h => attemptCorrect(h)).map(h => h.t),
    ...(c.submissions ?? []).filter(x => !x.undated && /accepted/i.test(x.status)).map(x => x.t),
  ];
  const ok = ts.filter(Number.isFinite);
  if (ok.length) return Math.min(...ok);
  const h0 = c.history?.[0]?.t;
  return (c.reps ?? 0) > 0 && Number.isFinite(h0) ? h0 : null;
}

function solvedProblems(cards, metaAll, nc = null) {
  const out = [];
  for (const c of Object.values(cards)) {
    if (!c?.slug || !isSolved(c)) continue;
    const m = metaAll[c.slug];
    const first = firstSolvedAt(c);
    // Solved only on NeetCode (no date): sort before everything dated, so
    // these form the trunk near the centre rather than a fake burst today.
    const undated = first == null && (c.submissions ?? []).some(x => x.undated);
    out.push({
      slug: c.slug, title: c.title || c.slug, site: c.site || 'leetcode',
      tags: tagSlugs(m), tagNames: (m?.tags || []).map(t => t.name),
      difficulty: m?.difficulty ?? null,
      acRate: m?.acRate ?? null,                 // with the label, places it by difficulty
      t: undated ? 0 : (first ?? c.history?.[0]?.t ?? Date.now()),
      undated,
      due: c.due ?? null, reviews: (c.history ?? []).length, lapses: c.lapses ?? 0,
      url: normalizeProblemUrl(c.lastUrl || problemUrl(c.site || 'leetcode', c.slug)),
      nc: nc?.bySlug[c.slug]?.n ?? null,
      // what the growth view links by: LeetCode's curated similar questions,
      // then NeetCode's pattern (e.g. "1-D Dynamic Programming")
      similar: m?.similar ?? [],
      pattern: nc?.bySlug[c.slug]?.p ?? null,
      starred: !!c.starred,                      // ★ come back to this
      solveTimes: solveTimes(c),                 // for phases; dropped before it leaves the worker
    });
  }
  return out.sort((a, b) => a.t - b.t || (a.slug < b.slug ? -1 : 1));
}

// ---------- NeetCode ----------
// data/neetcode.json (scripts/update-neetcode.mjs): LeetCode slug -> NeetCode
// page slug, pattern, and list membership (bit 1 NeetCode 150, 2 NeetCode
// 250, 4 Blind 75).
let ncMemo = null;
async function neetcodeIndex() {
  if (ncMemo) return ncMemo;
  try {
    const snap = await (await fetch(chrome.runtime.getURL('data/neetcode.json'))).json();
    const bySlug = Object.fromEntries((snap.rows || []).map(r => [r.s, r]));
    ncMemo = {
      bySlug,
      nc150: snap.rows.filter(r => r.f & 1).map(r => r.s),
      nc250: snap.rows.filter(r => r.f & 2).map(r => r.s),
    };
  } catch (e) {
    ncMemo = { bySlug: {}, nc150: [], nc250: [] };
  }
  return ncMemo;
}
const neetcodeUrl = (ncSlug) => (ncSlug ? `https://neetcode.io/problems/${ncSlug}` : null);

/**
 * Merge NeetCode's completed list (LeetCode slugs, read from neetcode.io by
 * content/neetcode-sync.js). NeetCode keeps no dates, so each becomes one
 * undated Accepted entry with a stable id — re-syncs never duplicate, and
 * undated entries are kept out of the daily tracker and streak. New problems
 * join reviews a few a day, like an import.
 */
async function mergeNeetcodeProgress(slugs, account) {
  const valid = [...new Set(slugs.map(x => String(x).toLowerCase()).filter(x => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(x)))];
  const cards = await getCards();
  const cat = await catalogIndex();
  const nc = await neetcodeIndex();
  const now = Date.now();
  let added = 0, newCards = 0;
  for (const slug of valid) {
    let c = cards[slug];
    if (!c) {
      c = newCard(slug, cat.bySlug[slug]?.title || nc.bySlug[slug]?.t || slugTitle(slug), 'leetcode');
      c.lastUrl = `https://leetcode.com/problems/${slug}/`;
      c.imported = true;
      c.due = Number.MAX_SAFE_INTEGER;            // scheduled just below
      cards[slug] = c;
      newCards += 1;
    }
    c.submissions = c.submissions || [];
    const id = `nc:${slug}`;
    if (c.submissions.some(x => x.id === id)) continue;
    c.submissions.push({ t: now, status: 'Accepted', id, source: 'neetcode', undated: true });
    added += 1;
  }
  const st = await getImportState();
  const scheduled = scheduleImported(cards, st?.perDay || 5, now);
  if (added || scheduled) await setCards(cards);
  await chrome.storage.local.set({ neetcodeSync: { at: now, count: valid.length, account, added, newCards } });
  return { ok: true, added, newCards, total: valid.length };
}

// ---------- goals ----------
async function richMeta() {
  await haveCatalog();
  return metaWithCatalog(await getAllMeta(), await catalogIndex());
}

async function getGoalsWithProgress() {
  const [goals, activeId, cards, metaAll] = [await getGoals(), await getActiveGoalId(), await getCards(), await richMeta()];
  const solved = solvedProblems(cards, metaAll);
  return {
    ok: true,
    activeId: goals.some(g => g.id === activeId) ? activeId : (goals[0]?.id ?? null),
    goals: goals.map(g => ({ ...g, progress: goalProgress(g, solved) })),
    totalSolved: solved.length,
    presets: { blind75: PRESETS.blind75.slugs.length, interviewTags: INTERVIEW_TAGS },
  };
}

async function saveGoal(fields) {
  let f = { ...fields };
  if (f.preset === 'blind75') f = { ...PRESETS.blind75, ...f, type: 'list', slugs: PRESETS.blind75.slugs };
  if (f.preset === 'nc150' || f.preset === 'nc250') {
    const nc = await neetcodeIndex();
    const slugs = f.preset === 'nc150' ? nc.nc150 : nc.nc250;
    f = { name: f.preset === 'nc150' ? 'NeetCode 150' : 'NeetCode 250', ...f, type: 'list', slugs };
  }
  if (f.type === 'list' && typeof f.slugsText === 'string') f.slugs = parseSlugList(f.slugsText);
  if (f.type === 'list' && !f.slugs?.length) return { ok: false, error: 'a list goal needs at least one problem' };
  if (f.type === 'tags' && !f.tags?.length) return { ok: false, error: 'pick at least one topic' };
  const goals = await getGoals();
  const prev = goals.find(g => g.id === f.id);
  const g = makeGoal({ ...prev, ...f });
  const next = prev ? goals.map(x => (x.id === g.id ? g : x)) : [...goals, g];
  await setGoals(next);
  if (!prev) await setActiveGoalId(g.id);
  return { ok: true, goal: g };
}

async function deleteGoal(id) {
  const goals = (await getGoals()).filter(g => g.id !== id);
  await setGoals(goals);
  if ((await getActiveGoalId()) === id) await setActiveGoalId(goals[0]?.id ?? null);
  return { ok: true };
}

async function goalById(id) {
  const goals = await getGoals();
  return goals.find(g => g.id === id) || null;
}

// Imported and NeetCode-synced problems never had their metadata fetched,
// and metadata from before v0.3 has no `similar` field — so the growth view
// can't link them by similar question. Fill those in slowly in the
// background (one request every ~0.4s, a batch per run) so links improve
// over a few visits without hammering LeetCode.
let similarBackfill = null;
let lastBackfillAt = 0;
function backfillSimilar(cards) {
  if (similarBackfill || Date.now() - lastBackfillAt < 10 * 60e3) return;
  lastBackfillAt = Date.now();
  similarBackfill = (async () => {
    try {
      const metaAll = await getAllMeta();
      const todo = Object.values(cards)
        .filter(c => isSolved(c) && !(metaAll[c.slug] && Array.isArray(metaAll[c.slug].similar)))
        .map(c => c.slug)
        .slice(0, 80);
      for (const slug of todo) {
        try {
          const m = await fetchQuestionMeta(slug);
          if (m) await upsertMeta(slug, m);
        } catch (e) { break; }                  // offline or rate-limited: try again next run
        await new Promise(r => setTimeout(r, 400));
      }
    } finally {
      similarBackfill = null;
    }
  })();
}

// ---------- prep phases ----------
// Named date windows ("Company A 2026") that group problems by the day you
// first solved them; the rest is "Unstructured". Stored in chrome.storage and
// edited in Options. The very first time, a personal seed can come from
// data/phases.local.json (git-ignored; format in data/phases.example.json),
// so your own timeline never lands in the repo.
// The seed file carries a version: a newer seed replaces phases that came
// from an older seed, but never ones you've edited in Options.
const PHASES_META = 'phasesMeta';              // { seedVersion, edited }
async function readPhaseSeed() {
  try {
    const r = await fetch(chrome.runtime.getURL('data/phases.local.json'));
    if (r.ok) { const j = await r.json(); return { version: Number(j.version) || 1, phases: j.phases || [] }; }
  } catch (e) { /* no seed file */ }
  return null;
}
async function loadPhases() {
  const raw = await getPhasesRaw();
  const meta = (await chrome.storage.local.get(PHASES_META))[PHASES_META] || {};
  if (raw !== undefined && meta.edited) return normalizePhases(raw);
  const seed = await readPhaseSeed();
  if (raw !== undefined && !(seed && seed.version > (meta.seedVersion || 0))) return normalizePhases(raw);
  const phases = normalizePhases(seed?.phases || []);
  await setPhases(phases);
  await chrome.storage.local.set({ [PHASES_META]: { seedVersion: seed?.version || 0, edited: false } });
  return phases;
}

async function savePhases(list) {
  const r = validatePhases(list);
  if (!r.ok) return r;
  await setPhases(r.phases);
  const meta = (await chrome.storage.local.get(PHASES_META))[PHASES_META] || {};
  await chrome.storage.local.set({ [PHASES_META]: { ...meta, edited: true } });
  return { ok: true, phases: r.phases };
}

// The new tab paints straight from a cached view. Keep that cache current
// here — whenever anything the graph shows changes, recompute it (debounced)
// into storage, which the page reads in its <head> without waking this
// worker — so a tab opened right after a solve never flashes the old graph.
const HOME_DEPS = ['cards', 'goals', 'activeGoal', 'phases', 'phasesMeta', 'meta', 'catalog'];
let homeTimer = null;
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !HOME_DEPS.some(k => k in changes)) return;
  clearTimeout(homeTimer);
  homeTimer = setTimeout(refreshHomeCache, 600);
});
async function refreshHomeCache() {
  try {
    const home = await getHome();
    if (home?.ok) await chrome.storage.local.set({ homeCache: { ...home, at: Date.now() } });
  } catch (e) { /* the page falls back to asking */ }
}

/** Everything the new-tab graph needs, in one round trip: goals + the active goal's view. */
async function getHome() {
  cfSync().catch(() => {});                 // throttled; picks up new Codeforces submissions
  const goals = await getGoalsWithProgress();
  const view = await getGoalView(goals.activeId);
  return { ok: !!view?.ok, goals, view };
}

/** Problems for the radial growth view, oldest first, each tagged with its phase. */
async function getGoalView(id) {
  const [cards, metaAll, nc, phases] = [await getCards(), await richMeta(), await neetcodeIndex(), await loadPhases()];
  backfillSimilar(cards);
  const goal = id ? await goalById(id) : null;
  const all = solvedProblems(cards, metaAll, nc);
  const problems = goal ? all.filter(p => goalMatches(goal, p.slug, p.tags)) : all;
  for (const p of problems) {
    p.phases = phasesFor(phases, p.solveTimes, p.undated);   // every prep it was solved in
    p.phase = p.phases[0];
    delete p.solveTimes;
  }
  const progress = goal ? goalProgress(goal, all) : { done: all.length, target: Math.max(all.length, 1), pct: 1 };
  return { ok: true, goal, progress, problems, phases: phaseSummary(phases, problems), strength: await strengthView(nc), now: Date.now() };
}

// How strong you are per topic and subtopic (lib/strength.js). It's about
// you, not the goal, and the graph still draws without it if it fails.
async function strengthView(nc) {
  try {
    const { attempts, cat, known } = await learnerState();
    const topicOf = (x) => primaryTopic(x.tags || [], nc.bySlug[x.slug]?.p);
    return topicStrength({
      // the interview topics are LeetCode's; Codeforces gets its own (the ICPC curriculum)
      attempts: attempts.filter(a => !isCf(a.slug)), items: { ...cat.bySlug, ...known }, rows: cat.rows,
      topicOf, subOf: (t, x) => subtopicOf(t, x.tags || []),
    });
  } catch (e) {
    console.warn('[lcanki] strength', e);
    return null;
  }
}

async function getRecommendations(id, k = 5, topic = null, sub = null) {
  ensureCatalog();                                   // refresh in the background if stale
  const { st, attempts, known, cat } = await learnerState();
  const nc = await neetcodeIndex();
  const goal = id ? await goalById(id) : null;
  const hidden = await getHidden();
  const catalog = (cat.rows.length ? cat.rows : Object.values(known)).filter(r => !hidden[r.slug]);
  const goalMatch = goal && goal.type !== 'all' ? (it) => goalMatches(goal, it.slug, it.tags || []) : null;
  let modelGoal = goalMatch ? { tags: goal.type === 'tags' ? goal.tags : [], matches: goalMatch } : null;
  // A topic (clicked on the graph) means problems on that arc only: within
  // the active goal when it still has some there, else from anywhere.
  const topicOfItem = (it) => primaryTopic(it.tags || [], nc.bySlug[it.slug]?.p);
  // A subtopic (clicked on an opened topic) narrows it further.
  const inTopic = topic ? (it) => topicOfItem(it) === topic && (!sub || subtopicOf(topic, it.tags || []) === sub) : null;
  const wantTags = topic ? (sub ? subtopicTags(topic, sub) : topicTags(topic)) : null;
  if (topic) modelGoal = { tags: wantTags, matches: goalMatch ? (it) => inTopic(it) && goalMatch(it) : inTopic };
  // Seeded per day + per attempt, so the list is stable until you do something.
  const seed = [...`${todayKey()}:${attempts.length}:${id || ''}:${topic || ''}:${sub || ''}`].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 7);
  const kk = Math.min(10, k || 5);
  let recs = recommend({ st, catalog, known, rng: mulberry32(seed), goal: modelGoal, k: kk });
  if (topic) {
    recs = recs.filter(r => r.onGoal);
    if (!recs.length && goalMatch) {
      recs = recommend({ st, catalog, known, rng: mulberry32(seed), goal: { tags: wantTags, matches: inTopic }, k: kk }).filter(r => r.onGoal);
    }
  }
  recs = recs.filter(r => !hidden[r.item.slug]);
  return {
    ok: true,
    recs: recs.map(r => ({
      slug: r.item.slug, title: r.item.title || r.item.slug, difficulty: r.item.difficulty ?? null,
      tags: r.item.tags || [], topic: topicOfItem(r.item), p: r.p, recall: r.recall, reason: r.reason, variant: r.variant,
      retry: r.retry, onGoal: r.onGoal, url: `https://leetcode.com/problems/${r.item.slug}/`,
      ncUrl: neetcodeUrl(nc.bySlug[r.item.slug]?.n),
      evidence: evidenceFor(r.item, attempts, known, 3),
    })),
    // Weakest among the goal's own topics when it has them — "you're weak at
    // combinatorics" is noise when you're preparing for a Google loop.
    weakest: mastery(st).filter(m => m.confident && (goal?.type !== 'tags' || goal.tags.includes(m.concept))).slice(0, 3),
    calibration: calibration(attempts),
    attempts: attempts.length,
    catalog: {
      size: cat.rows.length, fetchedAt: cat.at > 0 ? cat.at : null,
      refreshing: catalogStatus.refreshing, done: catalogStatus.done, total: catalogStatus.total,
      error: catalogStatus.error,
    },
  };
}

// ---------- LeetCode history import ----------
// The content script pages through your submissions (newest first) and hands
// each page here. Everything is merged by submission id — the same id the
// live verdict detector stores — so imports never double-count, and a re-run
// stops as soon as it reaches a page it has already seen.
const IMPORT_KEY = 'importState';
async function getImportState() { return (await chrome.storage.local.get(IMPORT_KEY))[IMPORT_KEY] || null; }
async function setImportState(st) { await chrome.storage.local.set({ [IMPORT_KEY]: st }); }

async function startImport(perDay = 5) {
  const prev = await getImportState();
  if (prev?.running && Date.now() - (prev.heartbeat || 0) < 60e3) return { ok: false, error: 'an import is already running' };
  let [tab] = await chrome.tabs.query({ url: ['https://leetcode.com/problems/*'] });
  let opened = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: 'https://leetcode.com/problems/two-sum/description/', active: false });
    opened = true;
  }
  const st = {
    running: true, startedAt: Date.now(), heartbeat: Date.now(), tabId: tab.id, opened,
    perDay: Math.min(50, Math.max(1, +perDay || 5)), pages: 0, added: 0, newCards: 0,
    completedOnce: !!prev?.completedOnce, error: null, cancelled: false,
  };
  await setImportState(st);
  // The tab may still be loading, or predate an extension reload (no content
  // script yet): retry, reloading it once if it never answers.
  for (let i = 0; i < 20; i++) {
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { kind: 'lc-import-run', cursor: {} });
      if (r?.started) return { ok: true, opened };
    } catch (e) { /* not ready yet */ }
    if (i === 8) chrome.tabs.reload(tab.id).catch(() => {});
    await new Promise(r => setTimeout(r, 750));
  }
  await setImportState({ ...st, running: false, error: 'could not reach a LeetCode tab — open any LeetCode problem and try again' });
  return { ok: false, error: 'could not reach a LeetCode tab' };
}

/** Pure merge, exported for tests via the message router. */
function mergeSubmissions(cards, subs) {
  let added = 0, newCards = 0;
  const touched = new Set();
  for (const x of subs) {
    const slug = x?.titleSlug;
    if (!slug || x.id == null) continue;
    const id = String(x.id);
    let c = cards[slug];
    if (!c) {
      c = newCard(slug, x.title || slugTitle(slug), 'leetcode');
      c.lastUrl = `https://leetcode.com/problems/${slug}/`;
      c.imported = true;
      c.due = Number.MAX_SAFE_INTEGER;     // placeholder: scheduled when the import finishes
      cards[slug] = c;
      newCards += 1;
    }
    c.submissions = c.submissions || [];
    if (c.submissions.some(s => s.id === id)) continue;
    const entry = { t: Number(x.timestamp) * 1000, status: x.statusDisplay || 'Unknown', id, source: 'import' };
    if (x.lang) entry.lang = x.lang;
    if (x.runtime && x.runtime !== 'N/A') entry.runtime = x.runtime;
    if (x.memory && x.memory !== 'N/A') entry.memory = x.memory;
    c.submissions.push(entry);
    touched.add(slug);
    added += 1;
  }
  for (const slug of touched) cards[slug].submissions.sort((a, b) => a.t - b.t);
  return { added, newCards };
}

async function importBatch(subs, cursor) {
  const st = await getImportState();
  if (!st?.running || st.cancelled) return { ok: true, stop: true };
  const cards = await getCards();
  const { added, newCards } = mergeSubmissions(cards, subs);
  await setCards(cards);
  const next = { ...st, pages: st.pages + 1, added: st.added + added, newCards: st.newCards + newCards,
                 cursor, heartbeat: Date.now() };
  // Caught up: a whole page we already had, after at least one full import.
  const caughtUp = added === 0 && st.completedOnce;
  await setImportState(next);
  if (caughtUp) { await finishImport(next); return { ok: true, stop: true }; }
  return { ok: true, stop: false };
}

async function importProgress(msg) {
  const st = (await getImportState()) || {};
  if (msg.finished) { await finishImport(st); return { ok: true }; }
  const error = msg.error === 'not-logged-in'
    ? 'LeetCode says you’re not logged in — sign in at leetcode.com in Chrome, then import again'
    : msg.error;
  // Whatever arrived before the failure still gets a real schedule, so no
  // imported problem is left sitting on its placeholder due date.
  const cards = await getCards();
  const scheduled = scheduleImported(cards, st.perDay || 5);
  if (scheduled) await setCards(cards);
  await setImportState({ ...st, running: false, error });
  if (st.opened && st.tabId) chrome.tabs.remove(st.tabId).catch(() => {});
  return { ok: true };
}

/**
 * Give imported problems a review schedule that trickles in instead of
 * dumping hundreds into "due now": `perDay` a day from tomorrow, the problems
 * you touched longest ago first (most likely forgotten).
 */
function scheduleImported(cards, perDay, now = Date.now()) {
  const pending = Object.values(cards).filter(c => c.imported && c.due === Number.MAX_SAFE_INTEGER);
  const lastTouch = (c) => (c.submissions?.length ? c.submissions[c.submissions.length - 1].t : 0);
  pending.sort((a, b) => lastTouch(a) - lastTouch(b));
  const start = new Date(now);
  start.setHours(9, 0, 0, 0);
  start.setDate(start.getDate() + 1);
  pending.forEach((c, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + Math.floor(i / perDay));
    c.due = d.getTime() + (i % perDay) * 60e3;
    c.intervalMin = 0;
  });
  return pending.length;
}

async function finishImport(st) {
  const cards = await getCards();
  const scheduled = scheduleImported(cards, st.perDay || 5);
  await setCards(cards);
  await setImportState({ ...st, running: false, completedOnce: true, finishedAt: Date.now(), scheduled, error: null });
  if (st.opened && st.tabId) chrome.tabs.remove(st.tabId).catch(() => {});
}

// ---------- Drill bridge ----------
// The attempt log in Drill's `attempts` table shape (src/embed/engine.py
// SCHEMA), one JSON object per line, items namespaced "lc:<slug>". Committed
// to the tracker repo as drill/attempts.jsonl and downloadable from Options,
// so Drill's analysis (calibration, experiment_report) can run on real
// LeetCode practice.
async function drillAttemptsJsonl() {
  const [metaAll, cat] = [await richMeta(), await catalogIndex()];
  const cf = await cfIndex();
  const attempts = [...cardsToAttempts(await getCards(), metaAll), ...cfAttempts(await cfSubsIfOn(), cf.bySlug)]
    .sort((a, b) => a.ts - b.ts);
  return attempts.map(a => isCf(a.slug) ? JSON.stringify({
    // Codeforces practice, in Drill's own Codeforces item ids (cf:<contest>/<index>)
    user: 'leetcode', item: drillCfId(a.slug), ts: a.ts / 1000, correct: a.correct, p_pred: null,
    n_pass: null, n_tests: null, verdict: a.verdict, seconds: a.seconds, code: '', phase: 'practice', kind: a.kind,
    concepts: a.tags, factors: null, fails: a.fails ?? null, rating: cf.bySlug[a.slug]?.rating ?? null,
  }) : JSON.stringify({
    user: 'leetcode', item: `lc:${a.slug}`, ts: a.ts / 1000, correct: a.correct,
    p_pred: a.pPred, n_pass: null, n_tests: null, verdict: a.verdict, seconds: a.seconds,
    code: '', phase: 'practice', kind: a.kind, concepts: a.tags, factors: a.factors,
    perceived: a.perceived ?? null,             // 1 easy … 4 hard, from the rating card
    fails: a.fails ?? null,                     // wrong submissions before Accepted (topic strength uses it)
    failed_runs: a.failedRuns ?? null,          // Runs with wrong output / a crash before Accepted
    // what the extension's difficulty prior was built from, so Drill's prior
    // check doesn't have to re-fetch today's (drifted) acceptance rates
    difficulty: metaAll[a.slug]?.difficulty ?? cat.bySlug[a.slug]?.difficulty ?? null,
    acRate: metaAll[a.slug]?.acRate ?? cat.bySlug[a.slug]?.acRate ?? null,
  })).join('\n') + (attempts.length ? '\n' : '');
}

// ---------- quant-drills bridge ----------
// The quant-drills static site has no GitHub token; it posts a full card and we
// own the commit. We write ONLY under quant/ (+ quant/README.md dashboard) and
// NEVER the global README.md/log.md/stats.json, so leetcode + quant coexist in
// one repo without clobbering each other.
let quantQueue = Promise.resolve();   // serialize commits: one branch-ref update at a time

// Only accept quant grades from the trusted quant-drills origins. The manifest
// match is port-agnostic, so this is the real gate. Keep in sync with the
// allow-list in content/quant.js. card.id is additionally validated below so a
// crafted id can never escape the quant/ prefix.
const QUANT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
function quantSenderAllowed(sender) {
  try {
    const u = new URL((sender && sender.url) || '');
    if (u.protocol === 'file:') return true;   // user opening the static site off disk
    if (u.origin === 'http://localhost:8765' || u.origin === 'http://127.0.0.1:8765') return true;
    if (u.origin === 'https://cmbenello.github.io' && u.pathname.startsWith('/quant')) return true;
  } catch (e) {}
  return false;
}

function quantFmtDate(ms) { return dayKeyMs(ms); }

function quantMetaJson(card) {
  const sr = card.sr || {};
  const due = (sr.dueTs != null) ? sr.dueTs : Date.now();
  const lapses = (card.history || []).filter(h => h.result === 'incorrect').length;
  return JSON.stringify({
    slug: card.id, title: card.title, site: 'quant', url: card.url,
    difficulty: card.difficulty || null, difficultyNum: card.difficultyNum ?? null,
    tags: Array.isArray(card.tags) ? card.tags : [],
    intervalMin: Math.round((sr.intervalDays || 0) * 1440),
    reps: sr.reps || 0, lapses, ease: sr.ease ?? null,
    due, dueIso: new Date(due).toISOString(), history: card.history || [],
  }, null, 2) + '\n';
}
function quantStatementMd(card) {
  const L = [`# ${card.title}`, '', card.statement || ''];
  if (Array.isArray(card.parts)) card.parts.forEach((pt, i) => { L.push('', pt.prompt || `Part ${i + 1}`); });
  L.push('', '---', `_Source: ${card.source || 'quant-drills'}_`);
  return L.join('\n') + '\n';
}
function quantSolutionMd(card) {
  const L = [`# Solution — ${card.title}`, ''];
  if (Array.isArray(card.parts)) {
    card.parts.forEach((pt, i) => {
      L.push(`## Part ${String.fromCharCode(97 + i)}`);
      if (pt.answer != null) L.push(`**Answer:** \`${pt.answer}\``, '');
      L.push(pt.solution || '_(no solution)_', '');
    });
  } else {
    if (card.answer != null) L.push(`**Answer:** \`${card.answer}\``, '');
    L.push(card.solution || '_(no solution)_', '');
  }
  if (card.hints && card.hints.length) { L.push('## Hints'); card.hints.forEach((h, i) => L.push(`${i + 1}. ${h}`)); }
  return L.join('\n') + '\n';
}
function quantProblemReadme(card) {
  const sr = card.sr || {};
  const due = (sr.dueTs != null) ? sr.dueTs : Date.now();
  const lapses = (card.history || []).filter(h => h.result === 'incorrect').length;
  const L = [`# ${card.title}`, ''];
  L.push(`**Difficulty:** ${card.difficulty || '?'}${card.difficultyNum ? ` (${card.difficultyNum}/5)` : ''}  `);
  if (card.topic) L.push(`**Topic:** ${card.topic}  `);
  if (card.firms && card.firms.length) L.push(`**Firms:** ${card.firms.join(', ')}  `);
  L.push('**Site:** quant-drills', '');
  L.push('## Status');
  L.push(`- **Reps:** ${sr.reps || 0}`);
  L.push(`- **Lapses:** ${lapses}`);
  L.push(`- **Ease:** ${sr.ease ?? '—'}`);
  L.push(`- **Interval:** ${sr.intervalDays ? sr.intervalDays + ' d' : '—'}`);
  L.push(`- **Next due:** ${quantFmtDate(due)}`, '');
  L.push('See [statement.md](./statement.md), [solution.md](./solution.md). [notes.md](./notes.md) is yours — never overwritten.', '');
  L.push('## Review history', '');
  const hist = card.history || [];
  if (!hist.length) L.push('_No reviews yet._');
  else {
    L.push('| When | Result | Confidence |', '| --- | --- | --- |');
    hist.slice().reverse().forEach(h => {
      const when = new Date(h.t).toISOString().replace('T', ' ').slice(0, 16);
      L.push(`| ${when} | ${h.result} | ${h.conf != null ? Math.round(h.conf * 100) + '%' : '—'} |`);
    });
  }
  L.push('', '---', '_Auto-generated by the quant-drills bridge on every grade._');
  return L.join('\n') + '\n';
}
function quantSeedNotes(card) {
  return [`# Notes — ${card.title}`, '', 'This file is yours; the bridge never overwrites it after this seed.', '',
    '## My approach', '', '_…_', '', '## Where I slipped', '', '_…_', ''].join('\n');
}
function quantDashboard(index) {
  const now = Date.now();
  const rows = Object.keys(index).map(id => ({ id, ...index[id] }));
  const due = rows.filter(r => (r.due || 0) <= now).sort((a, b) => (a.due || 0) - (b.due || 0));
  const diff = { Easy: 0, Medium: 0, Hard: 0, Unknown: 0 };
  rows.forEach(r => { if (diff[r.difficulty] != null) diff[r.difficulty]++; else diff.Unknown++; });
  const reviews = rows.reduce((s, r) => s + (r.reviews || 0), 0);
  const L = ['# Quant Drills — spaced repetition', ''];
  L.push(`_Auto-generated. ${rows.length} cards · ${reviews} reviews · ${due.length} due now._`, '');
  L.push(`**By difficulty:** Easy ${diff.Easy} · Medium ${diff.Medium} · Hard ${diff.Hard}${diff.Unknown ? ` · Unknown ${diff.Unknown}` : ''}`, '');
  L.push(`## Due now (${due.length})`, '');
  if (!due.length) L.push('_Nothing due. 🎉_');
  else {
    L.push('| Problem | Difficulty | Reps | Due |', '| --- | --- | --- | --- |');
    due.slice(0, 50).forEach(r => L.push(`| [${r.title || r.id}](./${r.id}/) | ${r.difficulty || '—'} | ${r.reps || 0} | ${quantFmtDate(r.due || now)} |`));
  }
  L.push('', `## All cards (${rows.length})`, '');
  L.push('| Problem | Difficulty | Reps | Lapses | Next due |', '| --- | --- | --- | --- | --- |');
  rows.sort((a, b) => (a.due || 0) - (b.due || 0)).forEach(r =>
    L.push(`| [${r.title || r.id}](./${r.id}/) | ${r.difficulty || '—'} | ${r.reps || 0} | ${r.lapses || 0} | ${quantFmtDate(r.due || now)} |`));
  L.push('');
  return L.join('\n') + '\n';
}

async function getQuantIndex() { const o = await chrome.storage.local.get('quantCards'); return o.quantCards || {}; }

// Build the per-card files for ONE card and update its index entry in place.
// Returns null for a bad/crafted id (defense-in-depth: never let '../' escape
// the quant/ prefix and clobber a global file).
function quantCardFiles(card, index) {
  if (!card || !QUANT_ID_RE.test(card.id || '')) return null;
  if (!card.sr) card.sr = {};
  const dueNum = Number(card.sr.dueTs);
  card.sr.dueTs = Number.isFinite(dueNum) ? dueNum : Date.now();
  const dir = `quant/${card.id}`;
  const prev = index[card.id] || {};
  const sr = card.sr;
  const lapses = (card.history || []).filter(h => h.result === 'incorrect').length;
  const files = [
    { path: `${dir}/meta.json`, content: quantMetaJson(card) },
    { path: `${dir}/statement.md`, content: quantStatementMd(card) },
    { path: `${dir}/solution.md`, content: quantSolutionMd(card) },
    { path: `${dir}/README.md`, content: quantProblemReadme(card) },
  ];
  let notesCreated = prev.notesCreated;
  if (!notesCreated) { files.push({ path: `${dir}/notes.md`, content: quantSeedNotes(card) }); notesCreated = true; }
  index[card.id] = {
    title: card.title, difficulty: card.difficulty || '—', due: sr.dueTs,
    url: card.url || null, tags: Array.isArray(card.tags) ? card.tags.slice(0, 4) : [],
    reps: sr.reps || 0, lapses, reviews: (card.history || []).length,
    reviewTs: (card.history || []).map(h => h.t).filter(Boolean).slice(-60),  // per-day review timestamps for the heatmap
    lastTs: Date.now(), notesCreated,
  };
  return files;
}

// Public entries from the message router. Both serialize through quantQueue so
// commits never race the branch ref. A single grade is just a batch of one;
// the backfill sends ~20 at a time so 100 solved problems become ~5 commits.
function syncQuantCard(card) {
  if (!card || !card.id) return Promise.resolve({ ok: false, error: 'no card' });
  return syncQuantBatch([card]);
}
function syncQuantBatch(cards) {
  if (!Array.isArray(cards) || !cards.length) return Promise.resolve({ ok: false, error: 'no cards' });
  const run = () => doSyncQuantBatch(cards);
  quantQueue = quantQueue.then(run, run);   // continue even if a prior commit rejected
  return quantQueue;
}
async function doSyncQuantBatch(cards) {
  const settings = await getSettings();
  if (!settings.syncEnabled || !settings.githubToken || !settings.githubRepo) {
    return { ok: false, error: 'tracker sync is off — enable it (+ token + repo) in the extension options' };
  }
  const index = await getQuantIndex();
  let files = [];
  const syncedIds = [];
  for (const card of cards) {
    const f = quantCardFiles(card, index);   // also mutates index[card.id]
    if (f) { files = files.concat(f); syncedIds.push(card.id); }
  }
  if (!syncedIds.length) return { ok: false, error: 'no valid cards' };

  // Persist the index BEFORE generating dashboards so both quant/README.md and
  // the repo-root README.md include these cards. On a total commit failure the
  // local index is at worst this batch ahead of the repo; the next sync reconciles.
  await chrome.storage.local.set({ quantCards: index });
  files.push({ path: 'quant/README.md', content: quantDashboard(index) });
  files.push({ path: 'README.md', content: await renderReadme() });   // repo homepage carries a Quant section

  const message = syncedIds.length === 1
    ? `quant/${syncedIds[0]}: sync`
    : `quant: sync ${syncedIds.length} problems`;
  const r = await commitWithRetry({ token: settings.githubToken, repo: settings.githubRepo, message, files });
  if (r.ok) return { ok: true, syncedIds };   // index already persisted above
  console.error('[lcanki quant] batch commit failed', r.cause);
  return { ok: false, error: r.error };
}

// ---------- markdown rendering ----------

function asciiBar(values) {
  const max = Math.max(1, ...values);
  const blocks = ' ▁▂▃▄▅▆▇█';
  return values.map(v => blocks[Math.min(8, Math.round((v / max) * 8))]).join('');
}

// Map raw status strings to short categorical buckets.
function categorizeSubmission(status) {
  if (!status) return null;
  const s = String(status).toLowerCase();
  if (/accepted/.test(s))            return 'ac';
  if (/wrong answer/.test(s))        return 'wa';
  if (/time limit/.test(s))          return 'tle';
  if (/memory limit/.test(s))        return 'mle';
  if (/output limit/.test(s))        return 'ole';
  if (/runtime error/.test(s))       return 're';
  if (/compile error/.test(s))       return 'ce';
  return 'other';
}

function fmtSec(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return sec ? `${m}m ${sec}s` : `${m}m`;
}

function renderInitialNotes(card, meta) {
  const lines = [
    `# Notes — ${card.title}`,
    '',
    'This file is yours. The extension will never overwrite it after this initial seed.',
    '',
    '## Approach',
    '',
    '_Describe how you solved it (or how you intend to). Edge cases, complexity, gotchas._',
    '',
    '## Tricks / patterns',
    '',
    '_What technique did this rely on? (e.g. two pointers, monotonic stack, dp on subsets)._',
    '',
    '## Mistakes to avoid next time',
    '',
    '_Whatever bit you on this attempt._',
    '',
  ];
  return lines.join('\n');
}

function renderProblemReadme(card, meta) {
  const site = card.site || 'leetcode';
  const url = problemUrl(site, card.slug);
  const lines = [];
  lines.push(`# ${card.title}`);
  lines.push('');

  const headerBits = [];
  if (meta?.difficulty) headerBits.push(`**Difficulty:** ${meta.difficulty}`);
  if (meta?.tags?.length) headerBits.push(`**Tags:** ${meta.tags.map(t => t.name).join(', ')}`);
  headerBits.push(`**Site:** [${siteLabel(site)}](${url})`);
  lines.push(headerBits.join('  \n'));
  lines.push('');

  lines.push('## Status');
  lines.push('');
  lines.push(`- **Reps:** ${card.reps}`);
  lines.push(`- **Lapses:** ${card.lapses}`);
  lines.push(`- **Current interval:** ${formatDuration(card.intervalMin)}`);
  if (card.due) {
    lines.push(`- **Next due:** ${dayKeyMs(card.due)}`);
  }

  const history = card.history ?? [];
  if (history.length) {
    const totalDur  = history.reduce((s, h) => s + (h.durationMs || 0), 0);
    const totalRead = history.reduce((s, h) => s + (h.readingMs || 0), 0);
    const totalCode = history.reduce((s, h) => s + (h.codingMs  || 0), 0);
    lines.push(`- **Total time spent:** ${fmtSec(totalDur)}  (read ${fmtSec(totalRead)} · code ${fmtSec(totalCode)})`);
    if (history.length > 1) {
      lines.push(`- **Avg per attempt:** ${fmtSec(totalDur / history.length)}`);
    }
    const subs = card.submissions ?? [];
    if (subs.length) {
      const acs = subs.filter(s => /accepted/i.test(s.status)).length;
      lines.push(`- **AC rate:** ${acs}/${subs.length} attempts`);
      const counts = {};
      for (const s of subs) {
        const cat = categorizeSubmission(s.status);
        if (cat) counts[cat] = (counts[cat] || 0) + 1;
      }
      const breakdown = Object.entries(counts)
        .filter(([k]) => k !== 'ac')
        .map(([k, v]) => `${k.toUpperCase()}: ${v}`)
        .join(' · ');
      if (breakdown) lines.push(`- **Failures:** ${breakdown}`);
    }
  }
  lines.push('');

  lines.push('See [notes.md](./notes.md) for your approach + gotchas — that file is never overwritten by the extension.');
  lines.push('');

  lines.push('## Review history');
  lines.push('');
  if (!history.length) {
    lines.push('_No reviews yet._');
  } else {
    lines.push('| When | Grade | Result | Total | Read | Code | Runs | Wrong submits | Tripped up by | Lang |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const h of history.slice().reverse()) {
      const when = new Date(h.t).toISOString().replace('T', ' ').slice(0, 16);
      const grade = buttonLabelFor(h.q);
      const result = h.submission?.status || '—';
      const f = h.factors;
      // Runs: how many, and how many came back wrong (older entries didn't track them)
      const runs = f?.runs == null ? '—' : f.failedRuns ? `${f.runs} (${f.failedRuns} wrong)` : String(f.runs);
      const fails = f?.failsBeforeAc == null ? '—' : String(f.failsBeforeAc);
      const slip = mistakesOf(h).map(k => MISTAKE_BY_KEY[k].label).join(', ') || '—';
      lines.push(`| ${when} | ${grade} | ${result} | ${fmtSec(h.durationMs)} | ${fmtSec(h.readingMs)} | ${fmtSec(h.codingMs)} | ${runs} | ${fails} | ${slip} | ${h.lang || '—'} |`);
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('_This page is auto-generated by the LeetCode Anki extension on every grade._');
  return lines.join('\n') + '\n';
}

async function renderSiteReadme(site) {
  const cards = await getCards();
  const meta = await getAllMeta();
  const now = Date.now();

  const all = Object.values(cards).filter(c => (c.site || 'leetcode') === site);
  const dueNow = all.filter(c => (c.due ?? 0) <= now).sort((a, b) => (a.due ?? 0) - (b.due ?? 0));

  const diff = { Easy: 0, Medium: 0, Hard: 0, Unknown: 0 };
  for (const c of all) {
    const d = meta[c.slug]?.difficulty;
    if (d && diff[d] != null) diff[d] += 1;
    else diff.Unknown += 1;
  }

  const totalReviews = all.reduce((s, c) => s + (c.history?.length ?? 0), 0);
  const totalLapses  = all.reduce((s, c) => s + (c.lapses ?? 0), 0);

  // Per-tag aggregation: walk submission history, bucket by tag.
  // tagStats[tag] = { ac, wa, tle, re, mle, ce, ole, other, total }
  const tagStats = {};
  for (const c of all) {
    const tags = meta[c.slug]?.tags ?? [];
    if (!tags.length) continue;
    for (const h of c.history ?? []) {
      const cat = categorizeSubmission(h.submission?.status);
      if (!cat) continue;
      for (const t of tags) {
        const key = t.name;
        const entry = (tagStats[key] ??= { ac: 0, wa: 0, tle: 0, mle: 0, re: 0, ce: 0, ole: 0, other: 0, total: 0 });
        entry[cat] = (entry[cat] || 0) + 1;
        entry.total += 1;
      }
    }
  }
  const tagRows = Object.entries(tagStats)
    .filter(([, v]) => v.total >= 2)
    .map(([name, v]) => ({ name, ...v, acRate: v.ac / v.total }))
    .sort((a, b) => a.acRate - b.acRate);  // weakest first

  // 30-day activity for THIS site
  const byDay = {};
  for (const c of all) {
    for (const h of c.history ?? []) {
      const d = dayKeyMs(h.t);
      byDay[d] = (byDay[d] || 0) + 1;
    }
  }
  const days = lastNDayKeys(30).map(d => ({ d, n: byDay[d] ?? 0 }));
  const totalRecent = days.reduce((s, x) => s + x.n, 0);

  const lines = [];
  lines.push(`# ${siteLabel(site)} — Tracker`);
  lines.push('');
  lines.push(`- **Tracked:** ${all.length} (Easy ${diff.Easy} · Medium ${diff.Medium} · Hard ${diff.Hard}${diff.Unknown ? ` · ? ${diff.Unknown}` : ''})`);
  lines.push(`- **Total reviews:** ${totalReviews}`);
  lines.push(`- **Lapses:** ${totalLapses}`);
  lines.push(`- **Due now:** ${dueNow.length}`);
  lines.push('');
  lines.push('## Last 30 days');
  lines.push('');
  lines.push('```');
  lines.push(asciiBar(days.map(x => x.n)) + `  (${totalRecent} reviews)`);
  lines.push('```');
  lines.push('');

  if (tagRows.length) {
    lines.push('## Trouble tags');
    lines.push('');
    lines.push('Tags ranked by accept-rate (weakest first). Only tags with ≥2 submissions.');
    lines.push('');
    lines.push('| Tag | AC | WA | TLE | RE | Other | AC rate |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const t of tagRows.slice(0, 15)) {
      const other = t.mle + t.ce + t.ole + t.other;
      const pct = (t.acRate * 100).toFixed(0) + '%';
      lines.push(`| ${t.name} | ${t.ac} | ${t.wa} | ${t.tle} | ${t.re} | ${other} | ${pct} |`);
    }
    lines.push('');
  }

  lines.push('## Due now');
  lines.push('');
  if (!dueNow.length) {
    lines.push('_Nothing due._');
  } else {
    lines.push('| Problem | Difficulty | Reps | Lapses | Last reviewed |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const c of dueNow.slice(0, 100)) {
      const d = meta[c.slug]?.difficulty ?? '—';
      const last = c.history?.length
        ? dayKeyMs(c.history.at(-1).t)
        : '—';
      lines.push(`| [${c.title}](./${c.slug}/) | ${d} | ${c.reps} | ${c.lapses} | ${last} |`);
    }
  }
  lines.push('');

  lines.push('## All tracked');
  lines.push('');
  if (!all.length) {
    lines.push('_None yet._');
  } else {
    const sorted = all.slice().sort((a, b) => (b.history?.length ?? 0) - (a.history?.length ?? 0));
    lines.push('| Problem | Difficulty | Reps | Lapses | Next due |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const c of sorted) {
      const d = meta[c.slug]?.difficulty ?? '—';
      const due = c.due && inReview(c) ? dayKeyMs(c.due) : '—';
      lines.push(`| [${c.title}](./${c.slug}/) | ${d} | ${c.reps} | ${c.lapses} | ${due} |`);
    }
  }
  return lines.join('\n') + '\n';
}

async function renderLog() {
  const cards = await getCards();
  const meta = await getAllMeta();
  const rows = [];
  for (const c of Object.values(cards)) {
    const site = c.site || 'leetcode';
    for (const h of c.history ?? []) {
      rows.push({
        t: h.t, slug: c.slug, title: c.title, site, q: h.q,
        durationMs: h.durationMs, readingMs: h.readingMs, codingMs: h.codingMs,
        submission: h.submission,
      });
    }
  }
  rows.sort((a, b) => b.t - a.t);

  const lines = [
    '# Review Log',
    '',
    '| When | Site | Problem | Difficulty | Grade | Result | Total | Read | Code |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of rows.slice(0, 1000)) {
    const when = new Date(r.t).toISOString().replace('T', ' ').slice(0, 16);
    const grade = buttonLabelFor(r.q);
    const diff = meta[r.slug]?.difficulty ?? '—';
    const result = r.submission?.status || '—';
    lines.push(`| ${when} | ${siteLabel(r.site)} | [${r.title}](./${r.site}/${r.slug}/) | ${diff} | ${grade} | ${result} | ${fmtSec(r.durationMs)} | ${fmtSec(r.readingMs)} | ${fmtSec(r.codingMs)} |`);
  }
  return lines.join('\n') + '\n';
}

async function renderReadme() {
  const cards = await getCards();
  const stats = await getStats();
  const now = Date.now();
  const quantCards = Object.values(await getQuantIndex());
  const quantDue = quantCards.filter(c => (c.due ?? 0) <= now).length;
  const quantReviews = quantCards.reduce((s, c) => s + (c.reviews || 0), 0);
  const cfSolvedN = Object.keys(cfSolved(await cfSubsIfOn())).length;
  let acc = null;
  try { acc = accuracy((await learnerState()).attempts, { now }); } catch (e) { /* the rest still renders */ }
  const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);

  const all = Object.values(cards);
  const bySite = { leetcode: [], neetcode: [] };
  for (const c of all) (bySite[c.site || 'leetcode'] ??= []).push(c);

  const dueNow = all.filter(c => (c.due ?? 0) <= now);
  const today = todayKey();
  const days = lastNDayKeys(30).map(d => ({ d, n: stats.byDay?.[d] ?? 0 }));

  const lines = [
    '# DSA Spaced Repetition Tracker',
    '',
    'Auto-generated by the [LeetCode Anki](https://github.com/) extension.',
    '',
    `- **Total tracked:** ${all.length} (LeetCode ${bySite.leetcode.length} · NeetCode ${bySite.neetcode.length}) · Quant ${quantCards.length}${cfSolvedN ? ` · Codeforces ${cfSolvedN} solved` : ''}`,
    `- **Total reviews:** ${stats.totalReviews ?? 0}${quantReviews ? ` (+${quantReviews} quant)` : ''}`,
    `- **Lapses:** ${stats.lapses ?? 0}`,
    `- **Reviewed today:** ${stats.byDay?.[today] ?? 0}`,
    `- **Due now:** ${dueNow.length}`,
    ...(acc && (acc.week.solves || acc.prev.solves) ? [
      `- **First try this week:** ${pct(acc.week.rate)} (${acc.week.firstTry} of ${acc.week.solves} solves with no wrong submission) · last week ${pct(acc.prev.rate)}`,
    ] : []),
    ...(acc?.mistakes.length ? [`- **Tripped up by (30 days):** ${acc.mistakes.map(m => `${m.label} ${m.n}`).join(' · ')}`] : []),
    '',
    '## Sites',
    '',
    `- [LeetCode](./leetcode/) — ${bySite.leetcode.length} tracked`,
    `- [NeetCode](./neetcode/) — ${bySite.neetcode.length} tracked`,
    `- [Quant Drills](./quant/) — ${quantCards.length} tracked · ${quantDue} due`,
    ...(cfSolvedN ? [`- [Codeforces](./codeforces/) — ${cfSolvedN} solved`] : []),
    '',
    '## Last 30 days (all sites)',
    '',
    '```',
    asciiBar(days.map(x => x.n)) + `  (${days.reduce((s, x) => s + x.n, 0)} reviews)`,
    '```',
    '',
  ];

  return lines.join('\n') + '\n';
}

// ---------- sister problems ----------
// A clean solve counts as reviewing the older problems it covers (same
// topic/subtopic or LeetCode "Similar Questions", at least as hard): see
// lib/sisters.js. Settled after every grade and before the due list is read.
async function familyInfo() {
  const [metaAll, nc] = [await richMeta(), await neetcodeIndex()];
  const memo = new Map();
  const infoOf = (slug) => {
    if (memo.has(slug)) return memo.get(slug);
    const m = metaAll[slug];
    let v = null;
    if (m && RANK[m.difficulty] != null) {
      const tags = tagSlugs(m);
      const topic = primaryTopic(tags, nc.bySlug[slug]?.p);
      const sub = subtopicOf(topic, tags);
      v = { family: `${topic}/${sub}`, topic, sub, rank: RANK[m.difficulty], similar: m.similar || [] };
    }
    memo.set(slug, v);
    return v;
  };
  return { infoOf, metaAll, nc };
}

let settling = null;
function settleSisters() {
  return settling ||= (async () => {
    try {
      const settings = await getSettings();
      const cards = await getCards();
      const { infoOf, metaAll } = await familyInfo();
      const solves = solvesFrom(cardsToAttempts(cards, metaAll), infoOf);
      if (!solves.length) return 0;
      const eligible = Object.values(cards).filter(c => inReview(c) && isSolved(c));
      const changed = settleCoverage(eligible, solves, infoOf, (c, q, t) => applyGrade(c, q, settings, t), Date.now());
      if (!changed.length) return 0;
      // re-read and touch only the schedule, so a grade that landed meanwhile isn't lost
      const fresh = await getCards();
      for (const c of changed) {
        const f = fresh[c.slug];
        if (!f || (f.history?.length ?? 0) !== (c.history?.length ?? 0)) continue;
        fresh[c.slug] = { ...f, intervalMin: c.intervalMin, ease: c.ease, reps: c.reps, lapses: c.lapses, due: c.due, coverage: c.coverage };
      }
      await setCards(fresh);
      return changed.length;
    } finally {
      settling = null;
    }
  })();
}

const topicLabelOf = (key) => TOPICS.find(t => t.key === key)?.label || key;
const RANK_NAME = ['Easy', 'Medium', 'Hard'];
const SISTER_P = 0.6;                    // aim for a sister you'd solve about 60% of the time
const SISTER_FAMILIES = 12;

// Due problems grouped by family, each with one fresh sister to try: solving
// it cleanly reviews the whole family at its difficulty.
async function sisterFamilies(due, cards) {
  if (!due.length) return [];
  const { infoOf } = await familyInfo();
  const fams = dueFamilies(due, infoOf);
  const { st, cat } = await learnerState();
  const tried = new Set([...Object.keys(cards), ...Object.keys(await getPending()), ...Object.keys(await getHidden())]);
  const pools = new Map();                     // family -> unseen free catalog rows
  for (const r of cat.rows) {
    if (r.paid || tried.has(r.slug)) continue;
    const info = infoOf(r.slug);
    if (!info) continue;
    let arr = pools.get(info.family);
    if (!arr) pools.set(info.family, arr = []);
    arr.push(r);
  }
  const used = new Set(), now = Date.now();
  const nc = await neetcodeIndex();
  return fams.slice(0, SISTER_FAMILIES).map(f => {
    const [topic, sub] = f.family.split('/');
    const pool = pools.get(f.family) || [];
    const similar = new Set(f.similar);
    const ranks = f.cards.map(c => infoOf(c.slug)?.rank ?? 0);
    // Score each unseen problem of this kind by how much of the area it
    // would review (a Medium covers the Easies and Mediums, not the Hard)
    // and how close you are to solving it (~60%), so a 30% Hard doesn't beat
    // a 60% Medium that clears four of five. Curated picks get a nudge:
    // LeetCode's Similar Questions of the due ones, then NeetCode's lists;
    // brand-new contest problems (id 3000+) a small knock.
    let best = null;
    for (const r of pool) {
      if (used.has(r.slug)) continue;
      const rank = RANK[r.difficulty];
      const share = ranks.filter(x => x <= rank).length / ranks.length;
      if (!share) continue;
      let p = 0.5;
      try { p = predict(st, r, now).p; } catch (e) {}
      const score = share - 1.5 * Math.abs(p - SISTER_P)
        + (similar.has(r.slug) ? 0.2 : 0) + (nc.bySlug[r.slug] ? 0.12 : 0) - (Number(r.id) >= 3000 ? 0.05 : 0);
      if (!best || score > best.score) best = { r, p, score, covers: Math.round(share * ranks.length) };
    }
    if (best) used.add(best.r.slug);
    return {
      family: f.family, topic, sub,
      label: `${topicLabelOf(topic)} · ${subtopicLabel(topic, sub)}`,
      rank: RANK_NAME[f.rank],
      cards: f.cards.map(c => ({ slug: c.slug, title: c.title, difficulty: c.meta?.difficulty ?? null, due: c.due, lastUrl: c.lastUrl || null, site: c.site || 'leetcode' })),
      sister: best && {
        slug: best.r.slug, title: best.r.title || best.r.slug, difficulty: best.r.difficulty,
        p: Math.round(best.p * 100) / 100, similar: similar.has(best.r.slug), covers: best.covers,
        url: `https://leetcode.com/problems/${best.r.slug}/`,
      },
    };
  }).concat(fams.length > SISTER_FAMILIES ? [{ more: fams.length - SISTER_FAMILIES }] : []);
}

// ---------- popup data ----------
async function getDueList() {
  await settleSisters().catch((e) => console.warn('[lcanki] sisters', e));
  const cards = await getCards();
  const meta = await getAllMeta();
  const session = await getSession();
  // Cards already passed in the active session (graded or skipped) should
  // not clutter the displayed due list — that's what makes the list look
  // unchanged after pressing × on a session problem.
  const passed = new Set(
    session ? session.queue.slice(0, session.index).map(q => q.slug) : []
  );
  const now = Date.now();
  const due = [], upcoming = [];
  for (const c of Object.values(cards)) {
    if (passed.has(c.slug) || !inReview(c)) continue;
    const enriched = { ...c, meta: meta[c.slug] ?? null };
    if ((c.due ?? 0) <= now) due.push(enriched); else upcoming.push(enriched);
  }
  due.sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  upcoming.sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  let families = null;
  try { families = await sisterFamilies(due, cards); } catch (e) { console.warn('[lcanki] due families', e); }
  return {
    ok: true,
    due,
    families,
    upcoming: upcoming.slice(0, 30),
    stats: await getStats(),
    total: Object.keys(cards).length,
    session,
  };
}

async function getCardStats(slug) {
  const card = await getCard(slug);
  if (!card) return { ok: false, error: 'no card' };
  const meta = await getMeta(slug);
  const history = card.history ?? [];

  const counts = { again: 0, hard: 0, good: 0, easy: 0 };
  let totalDur = 0, totalRead = 0, totalCode = 0, durSamples = 0;
  for (const h of history) {
    const id = h.button ?? buttonIdFor(h.q);
    if (counts[id] != null) counts[id] += 1;
    if (h.durationMs) { totalDur += h.durationMs; durSamples += 1; }
    if (h.readingMs) totalRead += h.readingMs;
    if (h.codingMs)  totalCode += h.codingMs;
  }
  const avgDurMs = durSamples ? totalDur / durSamples : 0;

  // Submission counts come from the per-card submissions array (every attempt),
  // not just the per-grade snapshots — so WA/TLE/RE attempts that never led
  // to a grade still show up.
  const subCounts = { ac: 0, wa: 0, tle: 0, mle: 0, re: 0, ce: 0, ole: 0, other: 0 };
  let submissions = 0, accepts = 0;
  for (const s of (card.submissions ?? [])) {
    const cat = categorizeSubmission(s.status);
    if (!cat) continue;
    subCounts[cat] += 1;
    submissions += 1;
    if (cat === 'ac') accepts += 1;
  }

  return {
    ok: true,
    card,
    meta,
    summary: {
      reviews: history.length,
      counts,
      subCounts,
      lapses: card.lapses,
      reps: card.reps,
      avgDurMs,
      totalReadMs: totalRead,
      totalCodeMs: totalCode,
      firstReviewAt: history[0]?.t ?? null,
      lastReviewAt: history.at(-1)?.t ?? null,
      due: card.due,
      intervalMin: card.intervalMin,
      submissions,
      accepts,
    },
    history,
  };
}

// ---------- retry queue ----------
// Queue items carry the payload needed to rebuild the commit
// ({ slug, code, language, url, message }). The old flush pushed only the
// dashboards and then cleared the queue — silently discarding every failed
// solution commit while reporting "flushed N".
async function flushSyncQueue() {
  const q = await getSyncQueue();
  if (!q.length) return { ok: true, flushed: 0 };

  const settings = await getSettings();
  if (!settings.syncEnabled || !settings.githubToken || !settings.githubRepo) {
    return { ok: false, error: 'sync disabled or unconfigured' };
  }

  // Coalesce: newest payload per slug wins (it has the freshest code/state).
  const latest = new Map();
  for (const item of q) latest.set(item.slug, item);

  const files = [];
  const cards = await getCards();
  for (const item of latest.values()) {
    const card = cards[item.slug];
    if (!card) continue;                       // card deleted since it queued
    files.push(...await problemFiles(card, item.code ?? null, item.language ?? null, item.url, settings));
  }
  const sites = new Set([...latest.values()].map(i => cards[i.slug]?.site).filter(Boolean));
  for (const site of sites) files.push({ path: `${site}/README.md`, content: await renderSiteReadme(site) });
  files.push({ path: 'log.md',     content: await renderLog() });
  files.push({ path: 'stats.json', content: JSON.stringify(await getStats(), null, 2) + '\n' });
  files.push({ path: 'README.md',  content: await renderReadme() });

  const slugs = [...latest.keys()];
  const message = slugs.length === 1
    ? (latest.get(slugs[0]).message || `${cards[slugs[0]]?.site || 'leetcode'}/${slugs[0]}: retry`)
    : `sync: retry ${slugs.length} queued problems`;

  const r = await commitWithRetry({ token: settings.githubToken, repo: settings.githubRepo, message, files });
  if (!r.ok) return { ok: false, error: r.error };
  await setSyncQueue([]);
  return { ok: true, flushed: slugs.length };
}

// Accepted but never graded (you closed the modal): commit the stashed code
// once it's been sitting for a while, so a solved problem always lands in the
// repo. Runs on the hourly alarm.
const PENDING_GRACE_MS = 30 * 60_000;
async function sweepUngradedAccepts() {
  const settings = await getSettings();
  if (!settings.syncEnabled || !settings.githubToken || !settings.githubRepo) return;
  const cards = await getCards();
  const now = Date.now();
  let queued = 0;
  for (const c of Object.values(cards)) {
    if (c.pendingCode == null || now - (c.pendingAt ?? now) < PENDING_GRACE_MS) continue;
    await pushSyncQueue({
      slug: c.slug, t: now, reason: 'ungraded accept',
      code: c.pendingCode, language: c.pendingLang ?? null, url: c.lastUrl,
      message: `${c.site || 'leetcode'}/${c.slug}: AC (ungraded)`,
    });
    delete c.pendingCode; delete c.pendingLang; delete c.pendingAt; delete c.pendingStatus;
    queued += 1;
  }
  if (!queued) return;
  await setCards(cards);
  await flushSyncQueue();
}

// ---------- daily reminder ----------
const REMINDER_ALARM = 'lcanki-daily-reminder';
const RETRY_ALARM = 'lcanki-retry';

function nextOccurrenceMs(hhmm) {
  const [h, m] = hhmm.split(':').map(n => parseInt(n, 10));
  const now = new Date();
  const target = new Date();
  target.setHours(h ?? 9, m ?? 0, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

async function scheduleDailyReminder() {
  const settings = await getSettings();
  await chrome.alarms.clear(REMINDER_ALARM);
  if (!settings.dailyReminderEnabled) return;
  const when = nextOccurrenceMs(settings.dailyReminderTime || '09:00');
  await chrome.alarms.create(REMINDER_ALARM, { when, periodInMinutes: 1440 });
}

async function fireDailyReminder() {
  const cards = await getCards();
  const meta = await getAllMeta();
  const now = Date.now();
  const due = Object.values(cards)
    .filter(c => (c.due ?? 0) <= now)
    .sort((a, b) => (a.due ?? 0) - (b.due ?? 0));

  if (!due.length) return;

  // 'basic', not 'list': macOS/Windows native notifications drop list items,
  // which left the body EMPTY whenever 5 or fewer problems were due.
  const names = due.slice(0, 3).map(c => {
    const d = meta[c.slug]?.difficulty;
    return `${c.title || c.slug}${d ? ` (${d})` : ''}`;
  });
  const more = due.length > 3 ? ` +${due.length - 3} more` : '';

  chrome.notifications.create('lcanki-daily', {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title: `${due.length} problem${due.length === 1 ? '' : 's'} due today`,
    message: names.join(' · ') + more,
    priority: 1,
  });
}

chrome.notifications?.onClicked.addListener((id) => {
  if (id === 'lcanki-daily') {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html') });
    chrome.notifications.clear(id);
  }
});

const SWEEP_ALARM = 'lcanki-sweep';
const CATALOG_ALARM = 'lcanki-catalog';
// Chrome stops an idle extension after ~30s; the next new tab then waits for
// a fresh process to start, and Chrome's own blank tab shows meanwhile. A
// no-op alarm every 30s keeps the process up, so new tabs paint at once.
const WARM_ALARM = 'lcanki-warm';

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === REMINDER_ALARM) fireDailyReminder().catch(() => {});
  if (a.name === SWEEP_ALARM) sweepUngradedAccepts().catch(() => {});
  if (a.name === CATALOG_ALARM) { ensureCatalog(); ensureCfCatalog(); cfSync().catch(() => {}); }
  // WARM_ALARM: nothing to do — waking up was the point
  // RETRY_ALARM was deliberately removed — sync now happens only on AC and
  // we never auto-flush. If a commit fails, retry manually via the popup.
});

// One-shot migration: re-normalize every stored lastUrl. Older versions of
// the extension saved URLs with /history, /solution, /description, etc.
// suffixes that caused session navigation to land on the wrong view.
async function normalizeAllStoredUrls() {
  const cards = await getCards();
  let changed = 0;
  for (const card of Object.values(cards)) {
    if (!card.lastUrl) continue;
    const fixed = normalizeProblemUrl(card.lastUrl);
    if (fixed !== card.lastUrl) {
      card.lastUrl = fixed;
      changed += 1;
    }
  }
  if (changed) {
    await setCards(cards);
    console.log(`[lcanki] normalized ${changed} card URL(s)`);
  }
}

// ---------- one-shot migrations ----------
// v1: rebuild stats from card history with LOCAL day keys. byDay used to be
// written with UTC keys, so every past evening review is filed under the wrong
// day. History timestamps are exact epoch-ms, so we can recompute precisely
// instead of guessing an offset. totalReviews/lapses are recomputed too so the
// counters can't drift from the cards they summarise.
async function rebuildStatsFromHistory() {
  const cards = await getCards();
  const prev = await getStats();
  const byDay = {};
  let totalReviews = 0, lapses = 0, lastReviewAt = 0;
  for (const c of Object.values(cards)) {
    for (const h of c.history ?? []) {
      if (!h?.t) continue;
      const k = dayKeyMs(h.t);
      byDay[k] = (byDay[k] || 0) + 1;
      totalReviews += 1;
      if ((h.q ?? 4) < 3) lapses += 1;
      if (h.t > lastReviewAt) lastReviewAt = h.t;
    }
  }
  await setStats({ ...prev, totalReviews, lapses, lastReviewAt, byDay });
  return { totalReviews, days: Object.keys(byDay).length };
}

// Clean submissions recorded by the old DOM scraper. Two patterns are
// provably bogus:
//   1. a burst — several verdicts within BURST_MS of each other. A human can't
//      submit twice in a few seconds; that's one submission plus stale history
//      re-renders. Keep only the LAST in the burst (the live verdict).
//   2. exact duplicates — same status within DUP_MS.
// Entries with a network submission id are authoritative and never touched.
const BURST_MS = 10_000;
async function cleanSubmissions({ dryRun = false } = {}) {
  const cards = await getCards();
  let removed = 0, flippedAc = 0, touchedCards = 0;
  for (const c of Object.values(cards)) {
    const subs = (c.submissions ?? []).slice().sort((a, b) => a.t - b.t);
    if (subs.length < 2) continue;
    const keep = [];
    for (let i = 0; i < subs.length; i++) {
      const cur = subs[i];
      if (cur.id) { keep.push(cur); continue; }          // authoritative
      const next = subs[i + 1];
      if (next && !next.id && next.t - cur.t < BURST_MS) {
        // cur is superseded by a later verdict in the same burst
        removed += 1;
        if (/accepted/i.test(cur.status) && !/accepted/i.test(next.status)) flippedAc += 1;
        continue;
      }
      keep.push(cur);
    }
    if (keep.length !== subs.length) {
      touchedCards += 1;
      if (!dryRun) c.submissions = keep;
    }
  }
  // Titles copied from the previous problem: the same title on two different
  // slugs means one of them is a stale copy. Fix any card whose title doesn't
  // match its slug, using LeetCode metadata when we have it.
  const meta = await getAllMeta();
  const byTitle = {};
  for (const c of Object.values(cards)) (byTitle[c.title] ??= []).push(c);
  let titlesFixed = 0;
  for (const c of Object.values(cards)) {
    const shared = (byTitle[c.title]?.length ?? 0) > 1;
    const m = meta[c.slug];
    let fixed = c.title;
    if (m?.title && (m.slug === c.slug || titleMatchesSlug(m.title, c.slug))) fixed = m.title;
    else if (shared && !titleMatchesSlug(c.title, c.slug)) fixed = slugTitle(c.slug);
    if (fixed !== c.title) { titlesFixed += 1; if (!dryRun) c.title = fixed; }
  }

  if (!dryRun && (touchedCards || titlesFixed)) await setCards(cards);
  return { ok: true, removed, phantomAccepts: flippedAc, cards: touchedCards, titlesFixed, dryRun };
}

// v3: persist the normalisation that getCards() applies on every read
// (lib/cards.js), so stored data is clean too.
const SCHEMA_VERSION = 3;
async function runMigrations() {
  const v = await getSchemaVersion();
  if (v < 3) {
    const raw = (await chrome.storage.local.get('cards')).cards || {};
    const fixed = sanitizeCards(raw);
    if (fixed) await setCards(raw);
    console.log('[lcanki] migration v3: normalised card records', { fixed });
  }
  if (v < 1) {
    const r = await rebuildStatsFromHistory();
    console.log('[lcanki] migration v1: rebuilt stats with local day keys', r);
  }
  if (v < 2) {
    const r = await cleanSubmissions();
    console.log('[lcanki] migration v2: cleaned mis-detected submissions + titles', r);
  }
  if (v < SCHEMA_VERSION) await setSchemaVersion(SCHEMA_VERSION);
}

function bootstrap() {
  // Clear any RETRY_ALARM lingering from a previous version — Chrome alarms
  // are persistent across extension reloads and would otherwise keep firing
  // dashboard-refresh commits.
  chrome.alarms.clear(RETRY_ALARM).catch(() => {});
  scheduleDailyReminder().catch(() => {});
  normalizeAllStoredUrls().catch(() => {});
  runMigrations().catch((e) => console.warn('[lcanki] migration failed', e));
  chrome.alarms.create(SWEEP_ALARM, { periodInMinutes: 60 });
  chrome.alarms.create(CATALOG_ALARM, { periodInMinutes: 24 * 60 });
  chrome.alarms.create(WARM_ALARM, { periodInMinutes: 0.5 });
  ensureCatalog();
  ensureCfCatalog();
}
chrome.runtime.onInstalled.addListener(bootstrap);

// An extension reload or update cuts every open LeetCode/NeetCode tab off
// from the extension: the script already running there can't save anything
// ("Extension context invalidated") until the tab is refreshed. So inject a
// fresh copy into each open tab instead; the cut-off one goes quiet by itself.
const CONTENT_URLS = ['https://leetcode.com/*', 'https://*.leetcode.com/*', 'https://neetcode.io/*', 'https://*.neetcode.io/*'];
async function reattachContentScripts() {
  if (!chrome.scripting) return;
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: CONTENT_URLS }); } catch (e) { return; }
  for (const tab of tabs) {
    if (!tab.id || tab.discarded) continue;
    const target = { tabId: tab.id };
    try {
      await chrome.scripting.executeScript({ target, files: ['content/inject.js'], world: 'MAIN' });   // no-op if already there
      await chrome.scripting.insertCSS({ target, files: ['content/widget.css'] });
      await chrome.scripting.executeScript({ target, files: ['content/leetcode.js'] });
      if (/neetcode\.io/.test(tab.url || '')) await chrome.scripting.executeScript({ target, files: ['content/neetcode-sync.js'] });
    } catch (e) { /* tab still loading, or not ours: the manifest covers it on its next load */ }
  }
}
chrome.runtime.onInstalled.addListener((d) => { if (d.reason === 'install' || d.reason === 'update') reattachContentScripts(); });
chrome.runtime.onStartup?.addListener(bootstrap);
