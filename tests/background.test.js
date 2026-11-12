// Run with:  node tests/background.test.js
//
// Loads the REAL service worker (extension/background.js) against a stubbed
// chrome.* — no network, no catalog — and drives its message handlers. Covers
// the bugs that motivated the v0.3 rewrite, so they can't quietly come back:
// verdict dedupe, off-page verdicts, stale titles, local day keys, and the
// logged prediction leaking the outcome it predicts.
import assert from 'node:assert/strict';
import { primaryTopic } from '../extension/lib/topics.js';
import { eloP, priorBeta } from '../extension/lib/model.js';

const store = {};
let onMessage = null;
const noop = { addListener() {} };
const storageListeners = [];
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => (typeof k === 'string' ? { [k]: structuredClone(store[k]) } : {}),
      set: async (o) => {
        const changes = {};
        for (const [k, v] of Object.entries(o)) { changes[k] = { newValue: v }; store[k] = structuredClone(v); }
        for (const f of storageListeners) f(changes, 'local');
      },
      remove: async (k) => { delete store[k]; },
    },
    onChanged: { addListener: (f) => storageListeners.push(f) },
  },
  runtime: { onMessage: { addListener: (f) => { onMessage = f; } }, onInstalled: noop, onStartup: noop, getURL: (p) => p, id: 't',
    // the coach's local helper, when a test stands one in (globalThis.__helper); otherwise "not installed"
    connectNative: () => {
      const msgL = [], discL = [];
      const port = {
        onMessage: { addListener: (f) => msgL.push(f) }, onDisconnect: { addListener: (f) => discL.push(f) },
        disconnect: () => {},
        postMessage: (m) => setTimeout(async () => {
          if (!globalThis.__helper) { globalThis.chrome.runtime.lastError = { message: 'Specified native messaging host not found.' }; discL.forEach(f => f()); globalThis.chrome.runtime.lastError = undefined; return; }
          const r = await globalThis.__helper(m);
          msgL.forEach(f => f(r));
        }, 0),
      };
      return port;
    },
  },
  webNavigation: { onHistoryStateUpdated: noop },
  alarms: { create() {}, clear: async () => true, onAlarm: noop },
  notifications: { create() {}, clear() {}, onClicked: noop },
  tabs: { query: async () => [], update: async () => {}, create: async () => {}, sendMessage: async () => {} },
};
// No network. Packaged extension files (data/*.json) are served from disk, as
// chrome.runtime.getURL + fetch would inside the extension.
import { readFileSync } from 'node:fs';
const EXT_DIR = new URL('../extension/', import.meta.url);
// A personal, git-ignored *.local.json never leaks into tests: a test sets
// `localSeed` when it wants one.
let localSeed = null;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (/\.local\.json$/.test(u)) {
    return localSeed ? { ok: true, status: 200, json: async () => localSeed } : { ok: false, status: 404, json: async () => ({}) };
  }
  // a stand-in GitHub (Git Data API) and codeforces.com, when a test sets them
  if (u.startsWith('https://api.github.com/') && globalThis.__github) return globalThis.__github(u, init);
  if (u.startsWith('https://codeforces.com/') && globalThis.__cfPage) return globalThis.__cfPage(u, init);
  if (!/^https?:/.test(u)) {
    const body = readFileSync(new URL(u, EXT_DIR), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body };
  }
  return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
};
const quiet = console.warn; console.warn = () => {};
await import('../extension/background.js');

const send = (msg) => new Promise((res) => onMessage(msg, { tab: { id: 1 } }, res));
const META = {
  'two-sum': { title: 'Two Sum', slug: 'two-sum', difficulty: 'Easy', acRate: 55,
    tags: [{ slug: 'array', name: 'Array' }, { slug: 'hash-table', name: 'Hash Table' }], similar: [] },
  'coin-change': { title: 'Coin Change', slug: 'coin-change', difficulty: 'Medium', acRate: 45,
    tags: [{ slug: 'dynamic-programming', name: 'DP' }], similar: [] },
};
function freshStore() {
  for (const k of Object.keys(store)) delete store[k];
  store.meta = Object.fromEntries(Object.entries(META).map(([k, v]) => [k, { ...v, fetchedAt: Date.now() }]));
}
const URL_TS = 'https://leetcode.com/problems/two-sum/';
// The honest cold-start prediction for Two Sum: nothing known, θ = 1200 everywhere.
const HONEST = Math.round(eloP(1200, priorBeta(META['two-sum'])) * 1000) / 1000;

async function acThenGrade(factors) {
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS,
    status: 'Accepted', submissionId: '501', source: 'network', code: 'x', language: 'python3' });
  return send({ kind: 'grade', slug: 'two-sum', title: 'Two Sum', quality: 4, durationMs: 300000,
    url: URL_TS, submission: { status: 'Accepted', at: Date.now() }, factors });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('logged prediction does not see the outcome (startedAt given)', async () => {
  freshStore();
  await acThenGrade({ peeked: false, hints: 0, failsBeforeAc: 0, startedAt: Date.now() - 10 * 60e3 });
  const h = store.cards['two-sum'].history.at(-1);
  assert.equal(h.pPred, HONEST, `logged ${h.pPred}, honest ${HONEST}`);
  assert.equal(h.pPredV, 2);
});

test('logged prediction does not see the outcome (old tab, no startedAt)', async () => {
  freshStore();
  await acThenGrade({ peeked: false, hints: 0, failsBeforeAc: 0 });
  assert.equal(store.cards['two-sum'].history.at(-1).pPred, HONEST);
});

test('a resubmitted verdict id is stored once', async () => {
  freshStore();
  const msg = { kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '9', source: 'network' };
  await send(msg);
  const r = await send(msg);
  assert.ok(r.duplicate);
  assert.equal(store.pendingProblems['two-sum'].submissions.length, 1);
});

test('a verdict landing after you navigated away is filed under its own problem', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'coin-change', title: 'Coin Change', url: null, status: 'Wrong Answer', submissionId: '10', source: 'network' });
  assert.equal(store.pendingProblems['coin-change'].submissions[0].status, 'Wrong Answer');
  assert.equal(store.pendingProblems['coin-change'].title, 'Coin Change');
});

test("the previous problem's title doesn't stick to a new card", async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'valid-anagram', title: 'Coin Change',
    url: 'https://leetcode.com/problems/valid-anagram/', status: 'Wrong Answer', submissionId: '11', source: 'network' });
  assert.equal(store.pendingProblems['valid-anagram'].title, 'Valid Anagram');
});

test('reviews are bucketed by LOCAL day', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  assert.equal(store.stats.byDay[key], 1);
});

test('Drill export: honest p_pred only, prior inputs included, abandoned attempts counted', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  // a pre-fix (v1) entry whose prediction had seen the outcome
  store.cards['two-sum'].history.unshift({ t: Date.now() - 9 * 86400e3, q: 4, pPred: 0.99 });
  // coin-change is tracked (rated long ago), so a later WA counts as an attempt
  store.cards['coin-change'] = { slug: 'coin-change', title: 'Coin Change', reps: 1, due: Date.now(), history: [{ t: Date.now() - 40 * 864e5, q: 4 }], submissions: [] };
  await send({ kind: 'recordSubmission', slug: 'coin-change', title: 'Coin Change', url: null, status: 'Wrong Answer', submissionId: '12', source: 'network' });
  const rows = (await send({ kind: 'exportDrill' })).jsonl.trim().split('\n').map(JSON.parse);
  const ts = rows.filter(r => r.item === 'lc:two-sum');
  assert.equal(ts[0].p_pred, null, 'v1 prediction dropped');
  assert.equal(ts.at(-1).p_pred, HONEST);
  assert.equal(ts.at(-1).difficulty, 'Easy');
  assert.equal(ts.at(-1).acRate, 55);
  assert.ok(rows.some(r => r.item === 'lc:coin-change' && r.kind === 'abandoned' && r.correct === 0));
});

// ---- history import ----
const T0 = Math.floor(Date.now() / 1000);
const PAGE = [
  { id: 1001, title: 'Two Sum', titleSlug: 'two-sum', statusDisplay: 'Accepted', lang: 'python3', runtime: '50 ms', memory: '17 MB', timestamp: String(T0 - 86400 * 200) },
  { id: 1002, title: 'Coin Change', titleSlug: 'coin-change', statusDisplay: 'Wrong Answer', lang: 'python3', runtime: 'N/A', memory: 'N/A', timestamp: String(T0 - 86400 * 100) },
  { id: 1003, title: 'Coin Change', titleSlug: 'coin-change', statusDisplay: 'Accepted', lang: 'python3', runtime: '900 ms', memory: '18 MB', timestamp: String(T0 - 86400 * 100 + 600) },
  { id: 1004, title: 'Valid Anagram', titleSlug: 'valid-anagram', statusDisplay: 'Accepted', lang: 'python3', runtime: '20 ms', memory: '16 MB', timestamp: String(T0 - 86400 * 10) },
];
const running = (extra = {}) => ({ running: true, perDay: 2, pages: 0, added: 0, newCards: 0, completedOnce: false, heartbeat: Date.now(), ...extra });
const localDay = (ms) => new Date(ms).toDateString();

test('history import: merges by submission id and never double-counts', async () => {
  freshStore();
  store.importState = running();
  let r = await send({ kind: 'importBatch', submissions: PAGE, cursor: { offset: 4 } });
  assert.ok(r.ok && !r.stop);
  r = await send({ kind: 'importBatch', submissions: PAGE, cursor: { offset: 8 } });   // same page again
  assert.equal(store.cards['coin-change'].submissions.length, 2);
  assert.equal(store.importState.added, 4);
  assert.equal(store.cards['coin-change'].title, 'Coin Change');
  assert.equal(store.cards['coin-change'].submissions[1].runtime, '900 ms');
  assert.equal(store.cards['coin-change'].submissions[0].runtime, undefined, "'N/A' isn't stored");
});

test('history import: reviews trickle in a few a day, oldest first, none due today', async () => {
  freshStore();
  store.importState = running();
  await send({ kind: 'importBatch', submissions: PAGE, cursor: {} });
  await send({ kind: 'importProgress', finished: true });
  const due = (s) => store.cards[s].due;
  for (const s of ['two-sum', 'coin-change', 'valid-anagram']) assert.ok(due(s) > Date.now(), `${s} due now`);
  assert.equal(localDay(due('two-sum')), localDay(due('coin-change')), 'perDay 2: first two share a day');
  assert.ok(due('valid-anagram') - due('two-sum') > 20 * 3600e3, 'third spills to the next day');
  assert.equal(store.importState.completedOnce, true);
  assert.equal(store.importState.scheduled, 3);
  const g = await send({ kind: 'getGoals' });
  assert.equal(g.totalSolved, 3, 'imported ACs count as solved');
});

test('history import: an already-graded problem keeps its own schedule', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  const before = store.cards['two-sum'].due;
  store.importState = running();
  await send({ kind: 'importBatch', submissions: PAGE, cursor: {} });
  await send({ kind: 'importProgress', finished: true });
  assert.equal(store.cards['two-sum'].due, before);
});

test('history import: a re-run stops at the first page it already has', async () => {
  freshStore();
  store.importState = running();
  await send({ kind: 'importBatch', submissions: PAGE, cursor: {} });
  await send({ kind: 'importProgress', finished: true });
  store.importState = running({ completedOnce: true });
  const r = await send({ kind: 'importBatch', submissions: PAGE, cursor: {} });
  assert.ok(r.stop, 'caught up');
  assert.equal(store.importState.running, false);
});

test('history import: logged out gives a clear message', async () => {
  freshStore();
  store.importState = running();
  await send({ kind: 'importProgress', error: 'not-logged-in' });
  assert.match(store.importState.error, /not logged in/);
  assert.equal(store.importState.running, false);
});

test('malformed card records cannot break goals, ranking or the due list', async () => {
  freshStore();
  const now = Date.now(), D = 864e5;
  store.cards = {
    'two-sum': { slug: 'two-sum', title: 'Two Sum', reps: 1, due: now - D, history: [{ t: now - 3 * D, q: 4 }], submissions: [{ t: now - 3 * D, status: 'Accepted' }] },
    'null-card': null,
    'no-slug': { title: 'No Slug', reps: 2, history: [{ t: now - 5 * D, q: 4 }] },
    'at-stamps': { slug: 'at-stamps', reps: 1, history: [{ at: now - 4 * D, q: 4 }], submissions: [{ at: now - 4 * D, status: 'Accepted' }] },
    'no-time': { slug: 'no-time', reps: 1, history: [{ q: 4 }], submissions: [{ status: 'Accepted' }] },
    'subs-object': { slug: 'subs-object', reps: 1, history: [{ t: now - 3 * D, q: 3 }], submissions: { a: 1 } },
    'bad-due': { slug: 'bad-due', reps: 1, due: 'soon', history: [{ t: now - 2 * D, q: 5 }] },
  };
  for (const kind of ['getGoals', 'getGoalView', 'getRecommendations', 'getDueList']) {
    const r = await send({ kind, id: null });
    assert.ok(r?.ok, `${kind}: ${r?.error}`);
  }
  const g = await send({ kind: 'getGoals' });
  assert.equal(g.totalSolved, 6, 'every recoverable card still counts');
  const v = await send({ kind: 'getGoalView', id: null });
  assert.ok(v.problems.every(p => Number.isFinite(p.t)), 'no NaN dates reach the growth view');
});

// ---- NeetCode ----
test('NeetCode sync: completions become undated solves, deduped, kept out of dated history', async () => {
  freshStore();
  let r = await send({ kind: 'neetcodeProgress', slugs: ['two-sum', 'contains-duplicate', 'Not A Slug!'], account: true });
  assert.ok(r.ok);
  assert.equal(r.added, 2);
  assert.equal(store.cards['contains-duplicate'].title, 'Contains Duplicate', 'title from the catalog');
  assert.ok(store.cards['two-sum'].due > Date.now(), 'joins reviews later, not due now');
  r = await send({ kind: 'neetcodeProgress', slugs: ['two-sum', 'contains-duplicate'], account: true });
  assert.equal(r.added, 0, 're-sync adds nothing');
  assert.equal(store.cards['two-sum'].submissions.length, 1);
  const g = await send({ kind: 'getGoals' });
  assert.equal(g.totalSolved, 2);
  const v = await send({ kind: 'getGoalView', id: null });
  assert.ok(v.problems.every(p => p.undated && p.t === 0), 'undated problems form the trunk');
  assert.equal(v.problems.find(p => p.slug === 'two-sum').nc, 'two-integer-sum', 'NeetCode page slug attached');
  const rows = (await send({ kind: 'exportDrill' })).jsonl.trim().split('\n').map(JSON.parse);
  assert.ok(rows.every(x => x.kind === 'neetcode' && x.correct === 1 && x.ts < 1));
});

test('NeetCode sync: a problem also solved on LeetCode keeps its real date', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  await send({ kind: 'neetcodeProgress', slugs: ['two-sum'], account: true });
  const v = await send({ kind: 'getGoalView', id: null });
  const p = v.problems.find(x => x.slug === 'two-sum');
  assert.ok(!p.undated && p.t > 0);
  const rows = (await send({ kind: 'exportDrill' })).jsonl.trim().split('\n').map(JSON.parse);
  assert.ok(!rows.some(x => x.kind === 'neetcode'), 'no extra undated attempt when a dated one exists');
});

test('getHome: goals and the active goal\'s view in one answer', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  const g = await send({ kind: 'saveGoal', goal: { name: 'Arrays', type: 'tags', tags: ['array'], target: 10 } });
  const h = await send({ kind: 'getHome' });
  assert.ok(h.ok && h.goals.ok && h.view.ok);
  assert.equal(h.goals.activeId, g.goal.id);
  assert.equal(h.view.goal.id, g.goal.id, 'the view is for the active goal');
  assert.ok(h.view.problems.some(p => p.slug === 'two-sum'));
  assert.ok(Array.isArray(h.view.phases));
});

test('topic suggestions: only problems on that arc, inside the active goal when it has some', async () => {
  freshStore();
  let r = await send({ kind: 'getRecommendations', topic: 'dp-1d', k: 5 });
  assert.ok(r.ok && r.recs.length > 0, 'something to suggest');
  for (const x of r.recs) assert.equal(x.topic, 'dp-1d', `${x.slug} is not a 1-D DP problem`);
  const g = await send({ kind: 'saveGoal', goal: { preset: 'blind75' } });
  r = await send({ kind: 'getRecommendations', id: g.goal.id, topic: 'graphs', k: 5 });
  assert.ok(r.recs.length > 0);
  for (const x of r.recs) {
    assert.equal(x.topic, 'graphs');
    assert.ok(x.onGoal, `${x.slug} should be from Blind 75`);
  }
});

test('ICPC: the curriculum starts from scratch, so old solves tick nothing off; a daily set is made and kept', async () => {
  freshStore();
  // an old clean solve of an implementation-ish problem, before the curriculum's start day
  const old = Date.now() - 30 * 864e5;
  store.cards = { 'two-sum': { slug: 'two-sum', title: 'Two Sum', site: 'leetcode', reps: 1, due: Date.now() + 864e5,
    history: [{ t: old, q: 4, submission: { status: 'Accepted' } }], submissions: [{ id: 'o1', t: old, status: 'Accepted' }] } };
  const r = await send({ kind: 'getToday' });
  assert.ok(r.ok, r.error);
  assert.equal(r.units.filter(u => u.done).length, 0, 'nothing done yet');
  assert.deepEqual(r.current.map(c => c.key), ['impl'], 'starts at the root');
  const since = new Date(); since.setHours(0, 0, 0, 0);
  assert.equal(r.since, since.getTime(), 'counting from the start of today');
  assert.equal(store.settings.icpcSince, since.getTime(), 'remembered');
  assert.equal(r.items.length, 4);
  assert.ok(r.items.filter(x => x.slot === 'learn').every(x => x.unit === 'impl'));
  const again = await send({ kind: 'getToday' });
  assert.deepEqual(again.items.map(x => x.slug), r.items.map(x => x.slug), 'same set on the next tab');
  const sw = await send({ kind: 'getToday', swap: r.items[0].slug });
  assert.notEqual(sw.items[0].slug, r.items[0].slug, 'swapped');
  assert.equal(sw.items[0].slot, r.items[0].slot);
});

test('a peek you cleared on the rating card ("Not true") is your own solve; one you left is help', async () => {
  freshStore();
  await acThenGrade({ peeked: true, peekedBy: 'clicked Solutions', hints: 0, failsBeforeAc: 0, startedAt: Date.now() - 10 * 60e3 });
  assert.equal((await send({ kind: 'getAccuracy' })).week.solves, 0, 'peeked: not counted as a solve');
  freshStore();
  await acThenGrade({ peeked: false, peekedBy: 'clicked Solutions', peekCleared: true, hints: 0, failsBeforeAc: 0, startedAt: Date.now() - 10 * 60e3 });
  const f = store.cards['two-sum'].history.at(-1).factors;
  assert.deepEqual([f.peeked, f.peekCleared, f.peekedBy], [false, true, 'clicked Solutions'], 'what set it off is kept');
  assert.deepEqual((await send({ kind: 'getAccuracy' })).week, { solves: 1, firstTry: 1, rate: 1 });
});

test('coach: an Accepted after a peek reaches it as solved, with the peek noted (not given up)', async () => {
  freshStore();
  const now = Date.now();
  store.cards ||= {};
  store.cards['spiral-matrix'] = { slug: 'spiral-matrix', title: 'Spiral Matrix', site: 'leetcode', reps: 1, lapses: 0, due: now + 864e5,
    history: [{ t: now - 3600e3, q: 3, perceived: 3, submission: { status: 'Accepted', at: now - 3600e3 },
                factors: { peeked: true, peekedBy: 'clicked Solutions', failsBeforeAc: 0, failedRuns: 5 } }],
    submissions: [{ id: 's1', t: now - 3600e3, status: 'Accepted' }] };
  let input = null;
  try {
    globalThis.__helper = async (m) => {
      if (m.type === 'ping') return { ok: true, version: 'test' };
      input = JSON.parse(m.prompt.split('\n\n').slice(1).join('\n\n'));
      return { ok: true, model: 'opus', plan: { note: 'ok', weaknesses: [], focus: [], need: [], drills: [], picks: [] } };
    };
    assert.ok((await send({ kind: 'coachRefresh' })).ok);
    const a = input.recentAttempts.find(x => /spiral/i.test(x.problem));
    assert.deepEqual([a.solved, a.peekedEditorial, a.failedRuns], [true, true, 5]);
  } finally {
    delete globalThis.__helper;
  }
});

test('coach: through the claude CLI helper, the plan sets the focus, adds a drill and picks today\'s problems', async () => {
  freshStore();
  let calls = 0, msg = null;
  try {
    let r = await send({ kind: 'getToday' });
    assert.equal(r.coach.on, false, 'off until the helper answers');
    const c0 = await send({ kind: 'coachRefresh' });
    assert.ok(!c0.ok && /install\.sh/.test(c0.error), 'no helper: says how to install it');
    globalThis.__helper = async (m) => {
      if (m.type === 'ping') return { ok: true, version: '2.1.318 (Claude Code)' };
      calls++;
      msg = m;
      const input = JSON.parse(m.prompt.split('\n\n').slice(1).join('\n\n'));
      const ids = input.shortlist.map(c => c.id);
      return { ok: true, model: 'claude-fable-5-2', plan: {
        note: 'Start with implementation; read every statement to the end.', weaknesses: [],
        focus: ['impl'], need: [{ unit: 'impl', solves: 6, why: 'build speed first' }],
        drills: [{ key: 'io', label: 'careful simulation', parent: 'impl', cfTags: ['implementation'], lcTags: ['simulation'], low: 800, high: 1100, solves: 2, why: 'off-by-ones' }],
        picks: [{ id: ids[0], slot: 'learn' }, { id: ids[1], slot: 'learn' }, { id: 'made-up-id', slot: 'learn' }],
      } };
    };
    const c = await send({ kind: 'coachRefresh' });
    assert.ok(c.ok, c.error);
    assert.equal(calls, 1);
    assert.equal(msg.type, 'coach');
    assert.ok(msg.schema && msg.system, 'the plan schema and the coach prompt go to claude');
    assert.equal(msg.model, 'opus', 'Opus by default');
    assert.match(msg.system, /LeetCode for coding interviews/, 'Codeforces off: coached for LeetCode interviews');
    r = await send({ kind: 'getToday' });
    assert.ok(r.coach.on && r.coach.note.startsWith('Start with implementation'));
    assert.equal(r.coach.model, 'claude-fable-5-2');
    assert.equal(r.units.find(u => u.key === 'impl').need, 6);
    const drill = r.units.find(u => u.drill);
    assert.ok(drill && drill.key === 'drill-io' && drill.after[0] === 'impl', 'the drill hangs off implementation');
    const coached = r.items.filter(x => x.coach);
    assert.equal(coached.length, 2, 'its picks lead today; the made-up id is dropped');
    assert.ok(coached.every(x => x.coach === true && !('why' in x)), 'no description of the problem (a spoiler)');
    for (const x of coached) assert.equal(r.coach.links[x.title], x.url, 'names it mentions can link to the problem');
    assert.deepEqual(r.items.map(x => x.slot), ['learn', 'learn', 'learn', 'stretch'], 'the set keeps its shape (no backlog here, so no review)');
    await send({ kind: 'getToday' });
    assert.equal(calls, 1, 'nothing new: no second call');
  } finally {
    delete globalThis.__helper;
  }
});

test('streak: days in a row you solved something (today joins with its first solve), the longest run, a 16-week calendar', async () => {
  freshStore();
  const at = (back, h = 12) => { const d = new Date(); d.setHours(h, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); };
  const key = (back) => { const d = new Date(at(back)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const solve = (slug, ...ts) => { store.cards[slug] = { slug, title: slug.replace(/-/g, ' '), site: 'leetcode', reps: 1, lapses: 0, due: at(-5),
    history: [], submissions: ts.map((t, i) => ({ id: `${slug}${i}`, t, status: 'Accepted' })) }; };
  store.cards = {};
  // solved 3 days running up to yesterday (two on one of them); earlier, a 5-day run; a day with only a wrong answer
  solve('a-one', at(1), at(2)); solve('a-two', at(2, 9)); solve('a-three', at(3));
  for (const b of [10, 11, 12, 13, 14]) solve(`run-${b}`, at(b));
  store.cards['missed'] = { slug: 'missed', title: 'Missed', site: 'leetcode', reps: 0, lapses: 0, due: at(-5), history: [],
    submissions: [{ id: 'm1', t: at(4), status: 'Wrong Answer' }] };
  // an old set kept only as counts, and one with its problems: finished after the last tab saw it
  store.dailyLog = { [key(20)]: { n: 4, done: 2 }, [key(2)]: { n: 2, done: 0, made: at(2, 8), slugs: ['a-two', 'a-one'] } };
  let r = await send({ kind: 'getToday' });
  assert.equal(r.streak, 3, 'yesterday and the two days before; nothing yet today doesn\'t break it');
  assert.equal(r.longest, 5);
  assert.equal(r.history.length, 16 * 7);
  assert.equal(r.history.at(-1).day, key(0));
  const day = (b) => r.history.find(h => h.day === key(b));
  assert.deepEqual([day(2).solved, day(2).titles], [2, ['a two', 'a one']], 'names in the order solved');
  assert.deepEqual([day(2).n, day(2).done, day(2).frac], [2, 2, 1], 'the set re-read from what you solved that day');
  assert.deepEqual([day(20).n, day(20).done, day(20).frac], [4, 2, 0.5], 'an old log keeps its counts');
  assert.equal(day(4).solved, 0, 'a wrong answer is not a solve');
  assert.equal(day(30).frac, null, 'no set that day');
  assert.equal(r.weekSolved, 3);
  // the first solve today: the streak goes up at once
  solve('today-one', Date.now());
  r = await send({ kind: 'getToday' });
  assert.equal(r.streak, 4);
  assert.equal(r.history.at(-1).solved, 1);
});

test('− / + on Today keep the set and what you\'ve done: fewer drops unfinished ones from the end, more adds', async () => {
  freshStore();
  const first = await send({ kind: 'getToday' });
  assert.equal(first.items.length, 4);
  const solved = first.items[3];                                // the last one, solved
  store.cards ||= {};
  store.cards[solved.slug] = { slug: solved.slug, title: solved.title, site: 'leetcode', reps: 1, lapses: 0, due: Date.now() + 864e5,
    history: [{ t: Date.now(), q: 4, factors: { failsBeforeAc: 0 } }], submissions: [{ id: 'z1', t: Date.now(), status: 'Accepted' }] };
  store.settings = { ...(store.settings || {}), dailyCount: 2 };
  const fewer = await send({ kind: 'getToday' });
  assert.equal(fewer.items.length, 2);
  assert.ok(fewer.items.some(x => x.slug === solved.slug && x.done), 'the solved one stays');
  assert.equal(fewer.items[0].slug, first.items[0].slug, 'unfinished ones go from the end');
  store.settings.dailyCount = 5;
  const more = await send({ kind: 'getToday' });
  assert.equal(more.items.length, 5);
  assert.deepEqual(more.items.slice(0, 2).map(x => x.slug), fewer.items.map(x => x.slug), 'the set is kept, new ones added after');
  assert.equal(new Set(more.items.map(x => x.slug)).size, 5, 'no repeats');
  assert.equal(more.done, 1);
});

test('Today goes past 8: + keeps adding to the set, and a new day makes that many', async () => {
  freshStore();
  const first = await send({ kind: 'getToday' });
  store.settings = { ...(store.settings || {}), dailyCount: 12 };
  const more = await send({ kind: 'getToday' });
  assert.equal(more.n, 12);
  assert.equal(more.items.length, 12);
  assert.deepEqual(more.items.slice(0, 4).map(x => x.slug), first.items.map(x => x.slug), 'the set is kept');
  assert.equal(new Set(more.items.map(x => x.slug)).size, 12, 'no repeats');
  store.dailySet = null;                                        // a new set at the same count
  const fresh = await send({ kind: 'getToday' });
  assert.equal(fresh.items.length, 12);
  store.settings.dailyCount = 99;
  assert.equal((await send({ kind: 'getToday' })).n, 30, 'capped at DAILY_MAX');
});

test('✕ on Today hides a problem for good: swapped for another, never picked again, and undo puts it back', async () => {
  freshStore();
  const first = await send({ kind: 'getToday' });
  const gone = first.items[1];
  const r = await send({ kind: 'hideProblem', slug: gone.slug, title: gone.title });
  assert.ok(r.ok);
  assert.equal(r.items.length, first.items.length, 'the set keeps its size');
  assert.ok(!r.items.some(x => x.slug === gone.slug), 'it left the set');
  const by = r.items[1];
  assert.notEqual(by.slug, gone.slug);
  assert.deepEqual((await send({ kind: 'getHidden' })).hidden.map(h => [h.slug, h.title]), [[gone.slug, gone.title]]);
  // a new set, and more of them: still never picked
  store.dailySet = null;
  store.settings = { ...(store.settings || {}), dailyCount: 20 };
  const fresh = await send({ kind: 'getToday' });
  assert.ok(!fresh.items.some(x => x.slug === gone.slug), 'not in a new set');
  // undo, straight after hiding: back in its place
  store.settings.dailyCount = first.items.length;
  store.dailySet = null;
  const again = await send({ kind: 'getToday' });
  const x = again.items[0];
  const hid = await send({ kind: 'hideProblem', slug: x.slug, title: x.title });
  const repl = hid.items[0].slug;
  const undone = await send({ kind: 'hideProblem', slug: x.slug, hide: false });
  assert.equal(undone.items[0].slug, x.slug, 'back where it was');
  assert.ok(!undone.items.some(y => y.slug === repl), 'its replacement went');
  assert.deepEqual((await send({ kind: 'getHidden' })).hidden.map(h => h.slug), [gone.slug], 'only the first stays hidden');
});

test('Today ticks any Accepted since the set was made: after a peek, and one you never rated', async () => {
  freshStore();
  const first = await send({ kind: 'getToday' });
  const [peeked, unrated, old] = first.items;
  const now = Date.now();
  store.cards ||= {};
  // graded, but you opened the editorial first: a miss for the model, still done today
  store.cards[peeked.slug] = { slug: peeked.slug, title: peeked.title, site: 'leetcode', reps: 1, lapses: 0, due: now + 864e5,
    history: [{ t: now, q: 3, perceived: 3, submission: { status: 'Accepted', at: now }, factors: { peeked: true, failsBeforeAc: 0 } }],
    submissions: [{ id: 'p1', t: now - 2000, status: 'Accepted' }] };
  // Accepted, then the tab closed before rating: it waits in pendingProblems
  store.pendingProblems = { [unrated.slug]: { title: unrated.title, site: 'leetcode', at: now,
    submissions: [{ id: 'u1', t: now - 60e3, status: 'Wrong Answer' }, { id: 'u2', t: now, status: 'Accepted' }] } };
  // solved, but before today's set was made: not today's
  store.cards[old.slug] = { slug: old.slug, title: old.title, site: 'leetcode', reps: 1, lapses: 0, due: now + 864e5,
    history: [{ t: store.dailySet.made - 3600e3, q: 4, factors: { failsBeforeAc: 0 } }],
    submissions: [{ id: 'o1', t: store.dailySet.made - 3600e3, status: 'Accepted' }] };
  const r = await send({ kind: 'getToday' });
  const done = Object.fromEntries(r.items.map(x => [x.slug, x.done]));
  assert.equal(done[peeked.slug], true, 'peeked, still done');
  assert.equal(done[unrated.slug], true, 'never rated, still done');
  assert.equal(done[old.slug], false, 'solved before the set was made');
  assert.equal(r.done, 2);
  // the calendar's hover: problems with an Accepted that day, any of them
  const sameDay = new Date(store.dailySet.made - 3600e3).toDateString() === new Date(now).toDateString();
  assert.equal(r.history.at(-1).solved, sameDay ? 3 : 2);
  assert.deepEqual([r.history.at(-1).n, r.history.at(-1).done], [4, 2]);
  assert.equal(r.history.at(-30).solved, 0);
  // the model's view is unchanged: the peeked solve is still a miss (only the earlier one counts)
  const acc = await send({ kind: 'getAccuracy' });
  assert.deepEqual(acc.week, { solves: 1, firstTry: 1, rate: 1 }, 'the peeked Accepted is not counted as a solve');
});

test('unit picks are consistent: today\'s problem for the unit first, then the same list on every click', async () => {
  freshStore();
  const t = await send({ kind: 'getToday' });
  const learn = t.items.find(x => x.slot === 'learn' && x.unit);
  assert.ok(learn, 'a learn problem with a unit');
  const a = await send({ kind: 'getUnitPicks', unit: learn.unit, k: 3 });
  const b = await send({ kind: 'getUnitPicks', unit: learn.unit, k: 3 });
  assert.equal(a.recs[0].slug, learn.slug, 'today\'s problem leads');
  assert.equal(a.recs[0].today, true);
  assert.deepEqual(b.recs.map(x => x.slug), a.recs.map(x => x.slug), 'same list again');
  assert.equal(new Set(a.recs.map(x => x.slug)).size, a.recs.length, 'no repeats');
});

test('Codeforces in the tracker: a dashboard first, then a folder (with code) per new solve', async () => {
  freshStore();
  const trees = [];
  const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  globalThis.__github = async (url, init) => {
    const path = url.replace('https://api.github.com', '');
    if (path === '/repos/me/tracker') return json({ default_branch: 'main' });
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: 'p1' } });
    if (path.includes('/git/commits/p1')) return json({ tree: { sha: 't1' } });
    if (path.endsWith('/git/trees')) { trees.push(JSON.parse(init.body).tree.map(f => f.path)); return json({ sha: 't2' }); }
    if (path.endsWith('/git/commits')) return json({ sha: 'c2' });
    if (path.includes('/git/refs/heads/main')) return json({});
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  globalThis.__cfPage = async () => ({ ok: true, status: 200, text: async () => '<pre id="program-source-text">int main(){}</pre>' });
  try {
    store.settings = { ...(store.settings || {}), cfEnabled: true, syncEnabled: true, githubToken: 't', githubRepo: 'me/tracker' };
    const now = Date.now();
    store.cfSubs = { handle: 'x', at: now, subs: [{ id: 10, t: now - 864e5, slug: 'cf-1000-A', v: 'OK', c: 0, l: 'GNU C++17' }] };
    let r = await send({ kind: 'cfTrack' });
    assert.ok(r.ok, r.error);
    assert.ok(trees[0].includes('codeforces/README.md') && trees[0].includes('README.md'));
    assert.ok(!trees[0].some(p => p.startsWith('codeforces/1000-A/')), 'history before joining: in the dashboard, no folder');
    store.cfSubs.subs.push({ id: 11, t: now - 3600e3, slug: 'cf-1000-B', v: 'WRONG_ANSWER', c: 0, l: 'GNU C++17' },
                           { id: 12, t: now, slug: 'cf-1000-B', v: 'OK', c: 0, l: 'GNU C++17' });
    r = await send({ kind: 'cfTrack' });
    assert.equal(r.committed, 1);
    assert.deepEqual(trees[1].filter(p => p.startsWith('codeforces/1000-B/')).sort(),
      ['codeforces/1000-B/README.md', 'codeforces/1000-B/meta.json', 'codeforces/1000-B/solution.cpp']);
    assert.ok(trees[1].includes('codeforces/README.md'));
    r = await send({ kind: 'cfTrack' });
    assert.equal(r.skipped, 'nothing new');
    assert.equal(trees.length, 2, 'no empty commits');
  } finally {
    delete globalThis.__github; delete globalThis.__cfPage;
  }
});

test('Codeforces submit: the verdict is watched, Accepted brings the card, the rating is kept', async () => {
  freshStore();
  const now = Math.floor(Date.now() / 1000) * 1000;      // the API has whole seconds
  store.settings = { cfEnabled: true, cfHandle: 'someone' };
  store.cfOpened = { 'cf-1000-A': { at: now - 25 * 60e3, seen: now } };
  const told = [];
  const prev = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, m) => { told.push({ tabId, ...m }); };
  let polls = 0;
  const raw = (verdict, passed) => ({ id: 777, contestId: 1000, creationTimeSeconds: Math.floor(now / 1000), programmingLanguage: 'GNU C++17',
    problem: { contestId: 1000, index: 'A', name: 'Alpha', rating: 1200, tags: ['math'] }, verdict, passedTestCount: passed, author: { participantType: 'PRACTICE' } });
  globalThis.__cfPage = async (url) => {
    // the watcher asks for the newest 10; a background sync (count=10000) gets nothing
    if (!/\/api\/user\.status\?handle=someone&from=1&count=10$/.test(url)) return { ok: true, status: 200, json: async () => ({ status: 'OK', result: [] }) };
    polls++;
    const result = polls === 1 ? [raw('TESTING', 3)] : [raw('OK', 12)];
    return { ok: true, status: 200, json: async () => ({ status: 'OK', result }) };
  };
  try {
    const r = await send({ kind: 'cfSubmitted', slug: 'cf-1000-A', at: now });
    assert.ok(r.ok && r.watching);
    await send({ kind: 'cfSubmitted', slug: 'cf-1000-A', at: now });     // the submissions page says it again
    await new Promise(r2 => setTimeout(r2, 5200));
    assert.equal(polls, 2, 'one watcher, not two');
    assert.deepEqual(told[0], { tabId: 1, kind: 'cfWatching', test: 4 });
    const v = told.find(m => m.kind === 'cfVerdict');
    assert.equal(v.verdict, 'OK');
    assert.equal(v.submissionId, 777);
    assert.equal(v.minutes, 25, 'from opening the problem');
    assert.equal(store.cfSubs.subs.at(-1).id, 777, 'stored at once');
    assert.equal(store.cfGrades[777].seconds, 25 * 60);
    await send({ kind: 'cfGrade', submissionId: 777, slug: 'cf-1000-A', perceived: 3, starred: true });
    assert.equal(store.cfGrades[777].perceived, 3);
    assert.equal(store.cfGrades[777].starred, true);
    assert.equal((await send({ kind: 'cfGrade', slug: 'cf-1000-A', perceived: 2 })).ok, false, 'needs the submission');
  } finally {
    chrome.tabs.sendMessage = prev; delete globalThis.__cfPage;
  }
});

test('Codeforces submit without a handle: the page is told to set one', async () => {
  freshStore();
  store.settings = { cfEnabled: true };
  const told = [];
  const prev = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, m) => { told.push(m); };
  try {
    await send({ kind: 'cfSubmitted', slug: 'cf-1000-A', at: Date.now() });
    await new Promise(r => setTimeout(r, 50));
    assert.equal(told[0].kind, 'cfVerdict');
    assert.match(told[0].error, /handle/);
  } finally { chrome.tabs.sendMessage = prev; }
});

test('LeetCode only by default: Codeforces is never fetched or used, and the path drops units LeetCode can\'t fill', async () => {
  freshStore();
  const now = Date.now();
  store.settings = { cfHandle: 'someone' };                       // a handle, but Codeforces not switched on
  store.cfSubs = { handle: 'someone', at: 0, subs: [{ id: 1, t: now - 3600e3, slug: 'cf-1000-A', v: 'OK', c: 0, l: 'PyPy 3-64' }] };
  let fetched = 0;
  const told = [];
  const prev = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, m) => { told.push(m); };
  globalThis.__cfPage = async () => { fetched++; return { ok: true, status: 200, json: async () => ({ status: 'OK', result: [] }) }; };
  try {
    const r = await send({ kind: 'getToday' });
    assert.ok(r.items.length && r.items.every(x => x.site === 'leetcode'), 'only LeetCode problems today');
    assert.equal(r.units.filter(u => !u.drill).length, 35);
    assert.ok(!r.units.some(u => ['flows', 'fft', 'constructive'].includes(u.key)), 'no Codeforces-only units');
    assert.ok(r.units.every(u => !u.solved.some(s => s.site === 'codeforces')), 'Codeforces solves don\'t count');
    assert.equal((await send({ kind: 'cfSync' })).off, true);
    await send({ kind: 'cfSubmitted', slug: 'cf-1000-A', at: now });
    await new Promise(res => setTimeout(res, 50));
    assert.equal(fetched, 0, 'nothing fetched from Codeforces');
    assert.equal(told.length, 0, 'the Codeforces page is left alone');
    // switched on: the full curriculum, and today's set is remade
    store.settings = { ...store.settings, cfEnabled: true };
    const on = await send({ kind: 'getToday' });
    assert.equal(on.units.filter(u => !u.drill).length, 53);
    assert.equal(store.dailySet.cf, true, 'remade for both sites');
  } finally {
    chrome.tabs.sendMessage = prev; delete globalThis.__cfPage;
  }
});

test('what tripped you up: tagged on the rating just given, counted on Today and for the coach', async () => {
  freshStore();
  await acThenGrade({ peeked: false, hints: 0, failsBeforeAc: 1, failedRuns: 1, startedAt: Date.now() - 10 * 60e3 });
  assert.equal((await send({ kind: 'tagMistake', slug: 'two-sum', mistake: 'made-up' })).ok, false, 'only the six kinds');
  assert.equal((await send({ kind: 'tagMistake', slug: 'two-sum', mistakes: ['edge', 'made-up'] })).ok, false, 'not even mixed in');
  assert.equal((await send({ kind: 'tagMistake', slug: 'two-sum', mistake: 'edge' })).ok, true, 'one key still works');
  assert.deepEqual(store.cards['two-sum'].history.at(-1).mistakes, ['edge']);
  // the card sends the whole set on every toggle: several, in list order, no repeats
  assert.deepEqual((await send({ kind: 'tagMistake', slug: 'two-sum', mistakes: ['misread', 'edge', 'edge'] })).mistakes, ['edge', 'misread']);
  const h = store.cards['two-sum'].history.at(-1);
  assert.deepEqual(h.mistakes, ['edge', 'misread']);
  assert.equal(h.mistake, undefined, 'one field, not two');
  const acc = await send({ kind: 'getAccuracy' });
  assert.ok(acc.ok && acc.kinds.length === 6);
  assert.deepEqual(acc.week, { solves: 1, firstTry: 0, rate: 0 }, 'a wrong submission first: not first try');
  assert.deepEqual(acc.mistakes.map(m => [m.key, m.n]), [['edge', 1], ['misread', 1]], 'each slip counted');
  assert.deepEqual(acc.month, { solves: 1, misses: 1, tagged: 1 }, 'still one tagged solve');
  const t = await send({ kind: 'getToday' });
  assert.deepEqual(t.accuracy.mistakes.map(m => m.key), ['edge', 'misread'], 'the new tab gets it with Today');
  // untoggled down to nothing: cleared
  assert.equal((await send({ kind: 'tagMistake', slug: 'two-sum', mistakes: [] })).ok, true);
  assert.equal(store.cards['two-sum'].history.at(-1).mistakes, undefined);
  assert.equal((await send({ kind: 'getAccuracy' })).month.tagged, 0);
  // a rating tagged before you could pick several still reads
  store.cards['two-sum'].history.at(-1).mistake = 'typo';
  assert.deepEqual((await send({ kind: 'getAccuracy' })).mistakes.map(m => m.key), ['typo']);
  store.cards['two-sum'].history.at(-1).t -= 31 * 60e3;
  assert.equal((await send({ kind: 'tagMistake', slug: 'two-sum', mistake: 'typo' })).ok, false, 'an old rating isn\'t retagged');
  assert.equal((await send({ kind: 'tagMistake', slug: 'never-seen', mistake: 'typo' })).ok, false);
});

test('★ star: set on a held solve, kept through Esc or a rating, shown on the graph', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '90', source: 'network' });
  let r = await send({ kind: 'setStar', slug: 'two-sum', starred: true });
  assert.ok(r.ok && r.pending);
  assert.equal((await send({ kind: 'getCardWithPredictions', slug: 'two-sum', title: 'Two Sum' })).starred, true, 'the bar sees it');
  await send({ kind: 'dismissRating', slug: 'two-sum' });
  assert.equal(store.cards['two-sum'].starred, true, 'Esc keeps the star');
  let v = await send({ kind: 'getGoalView', id: null });
  assert.equal(v.problems.find(p => p.slug === 'two-sum').starred, true);
  await send({ kind: 'setStar', slug: 'two-sum', starred: false });
  assert.ok(!store.cards['two-sum'].starred, 'unstarring a card');
  // starred, then rated
  await send({ kind: 'recordSubmission', slug: 'coin-change', title: 'Coin Change', url: 'https://leetcode.com/problems/coin-change/', status: 'Accepted', submissionId: '91', source: 'network' });
  await send({ kind: 'setStar', slug: 'coin-change', starred: true });
  await send({ kind: 'grade', slug: 'coin-change', title: 'Coin Change', quality: 3, durationMs: 1000, url: 'https://leetcode.com/problems/coin-change/', factors: { startedAt: Date.now() - 1000 } });
  assert.equal(store.cards['coin-change'].starred, true, 'rating keeps the star');
  assert.equal((await send({ kind: 'setStar', slug: 'never-seen', starred: true })).ok, false);
});

test('the new tab\'s cached view is kept current in storage when data changes', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  await new Promise(r => setTimeout(r, 900));          // debounced refresh
  const hc = store.homeCache;
  assert.ok(hc?.ok && hc.view.ok, 'written without the page asking');
  assert.ok(hc.view.problems.some(p => p.slug === 'two-sum'));
  await send({ kind: 'setStar', slug: 'two-sum', starred: true });
  await new Promise(r => setTimeout(r, 900));
  assert.equal(store.homeCache.view.problems.find(p => p.slug === 'two-sum').starred, true, 'and refreshed after a change');
});

test('difficulty lookup: metadata first, then the bundled catalog; unknown is null', async () => {
  freshStore();
  assert.equal((await send({ kind: 'getDifficulty', slug: 'two-sum' })).difficulty, 'Easy');
  assert.equal((await send({ kind: 'getDifficulty', slug: 'contains-duplicate' })).difficulty, 'Easy', 'from the catalog');
  assert.equal((await send({ kind: 'getDifficulty', slug: 'not-a-real-problem' })).difficulty, null);
  const r = await send({ kind: 'getCardWithPredictions', slug: 'coin-change', title: 'Coin Change' });
  assert.equal(r.difficulty, 'Medium');
});

test('rating 4 = felt hard: stored for the predictor, still a solve, never a lapse', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '600', source: 'network' });
  await send({ kind: 'grade', slug: 'two-sum', title: 'Two Sum', quality: 3, perceived: 4, durationMs: 1000, url: URL_TS,
               submission: { status: 'Accepted', at: Date.now() }, factors: { startedAt: Date.now() - 1000 } });
  const c = store.cards['two-sum'];
  assert.equal(c.history.at(-1).perceived, 4);
  assert.equal(c.lapses, 0, 'not a miss');
  const days = (c.due - Date.now()) / 864e5;
  assert.ok(days > 0.5 && days < 2, `back in about a day (${days.toFixed(2)}d)`);
  const rows = (await send({ kind: 'exportDrill' })).jsonl.trim().split('\n').map(JSON.parse);
  const g = rows.find(r => r.kind === 'graded');
  assert.equal(g.correct, 1);
  assert.equal(g.perceived, 4, 'the Drill export carries it');
});

test('wrong submissions before Accepted are counted, for topic strength', async () => {
  freshStore();
  for (const [id, status] of [['701', 'Wrong Answer'], ['702', 'Time Limit Exceeded'], ['703', 'Accepted']]) {
    await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status, submissionId: id, source: 'network' });
  }
  await send({ kind: 'dismissRating', slug: 'two-sum' });            // Esc on the card: kept, no review
  const rows = (await send({ kind: 'exportDrill' })).jsonl.trim().split('\n').map(JSON.parse);
  const r = rows.find(x => x.kind === 'ungraded-ac');
  assert.equal(r.correct, 1);
  assert.equal(r.fails, 2, 'two wrong tries before the Accepted');
  const v = await send({ kind: 'getGoalView', id: null });
  assert.ok(v.strength?.topics?.arrays, 'the view carries topic strength');
});

// ---- prep phases ----
const solvedOn = (slug, d, id) => ({ slug, title: slug, site: 'leetcode', reps: 1, lapses: 0, due: Date.now() + 864e5,
  history: [{ t: d.getTime(), q: 4 }], submissions: [{ t: d.getTime(), status: 'Accepted', id }] });

test('prep phases: grouped by LOCAL first-solve day; outside a phase or undated is Unstructured', async () => {
  freshStore();
  let r = await send({ kind: 'savePhases', phases: [
    { name: 'Company B', from: '2026-08-24' },
    { name: 'Company A', from: '2026-03-02', to: '2026-04-17' },
  ] });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.phases.map(p => p.name), ['Company A', 'Company B'], 'kept in date order');
  store.cards = {
    'two-sum': solvedOn('two-sum', new Date(2026, 3, 17, 23, 30), '1'),        // last evening of A: still A
    'coin-change': solvedOn('coin-change', new Date(2026, 6, 1, 12), '2'),     // between phases
    'house-robber': solvedOn('house-robber', new Date(2026, 9, 20, 9), '3'),   // B, ongoing
    'contains-duplicate': solvedOn('contains-duplicate', new Date(2025, 0, 5, 12), '4'),
  };
  await send({ kind: 'neetcodeProgress', slugs: ['valid-anagram'], account: true });   // undated
  const v = await send({ kind: 'getGoalView', id: null });
  const ph = Object.fromEntries(v.problems.map(p => [p.slug, p.phase]));
  assert.equal(ph['two-sum'], 'company-a');
  assert.equal(ph['coin-change'], 'unstructured');
  assert.equal(ph['house-robber'], 'company-b');
  assert.equal(ph['contains-duplicate'], 'unstructured');
  assert.equal(ph['valid-anagram'], 'unstructured');
  assert.deepEqual(v.phases.map(p => [p.name, p.count]), [['Company A', 1], ['Company B', 1], ['Unstructured', 3]]);
});

test('prep phases: a problem re-solved in a later prep counts in both', async () => {
  freshStore();
  await send({ kind: 'savePhases', phases: [
    { name: 'Company A', from: '2026-03-02', to: '2026-04-17' },
    { name: 'Company B', from: '2026-08-24' },
  ] });
  const a = new Date(2026, 2, 20, 12).getTime(), b = new Date(2026, 9, 5, 12).getTime();
  store.cards = { 'two-sum': { slug: 'two-sum', title: 'Two Sum', site: 'leetcode', reps: 1, lapses: 0, due: Date.now() + 864e5,
    history: [{ t: a, q: 4 }], submissions: [{ t: a, status: 'Accepted', id: '1' }, { t: b, status: 'Accepted', id: '2' }] } };
  const v = await send({ kind: 'getGoalView', id: null });
  const p = v.problems.find(x => x.slug === 'two-sum');
  assert.deepEqual(p.phases, ['company-a', 'company-b']);
  assert.ok(!('solveTimes' in p), 'raw solve times stay in the worker');
  assert.deepEqual(v.phases.map(x => [x.name, x.count]), [['Company A', 1], ['Company B', 1]]);
});

test('prep phases: seeded from data/phases.local.json; a newer seed replaces unedited phases, never edited ones', async () => {
  freshStore();
  localSeed = { version: 1, phases: [{ name: 'Seeded', from: '2026-01-01', to: '2026-02-01' }] };
  try {
    let r = await send({ kind: 'getPhases' });
    assert.deepEqual(r.phases.map(p => p.name), ['Seeded']);
    localSeed = { version: 1, phases: [{ name: 'Same version', from: '2026-03-01' }] };
    r = await send({ kind: 'getPhases' });
    assert.deepEqual(r.phases.map(p => p.name), ['Seeded'], 'same seed version: stored phases stay');
    localSeed = { version: 2, phases: [{ name: 'Better guess', from: '2026-03-01' }] };
    r = await send({ kind: 'getPhases' });
    assert.deepEqual(r.phases.map(p => p.name), ['Better guess'], 'newer seed replaces an unedited list');
    await send({ kind: 'savePhases', phases: [{ name: 'Mine', from: '2026-04-01' }] });
    localSeed = { version: 3, phases: [{ name: 'Even newer', from: '2026-05-01' }] };
    r = await send({ kind: 'getPhases' });
    assert.deepEqual(r.phases.map(p => p.name), ['Mine'], 'edits are never overwritten');
    await send({ kind: 'savePhases', phases: [] });
    r = await send({ kind: 'getPhases' });
    assert.deepEqual(r.phases, [], 'deleting them all is respected too');
  } finally { localSeed = null; }
  freshStore();
  assert.deepEqual((await send({ kind: 'getPhases' })).phases, [], 'no seed file: no phases');
});

test('prep phases: bad rows are refused with a reason, nothing saved', async () => {
  freshStore();
  await send({ kind: 'savePhases', phases: [{ name: 'Keep', from: '2026-01-01' }] });
  const r = await send({ kind: 'savePhases', phases: [{ name: 'Oops', from: '2026-05-10', to: '2026-04-01' }] });
  assert.equal(r.ok, false);
  assert.match(r.error, /ends before it starts/);
  assert.deepEqual((await send({ kind: 'getPhases' })).phases.map(p => p.name), ['Keep']);
});

test('NeetCode 150 / 250 goal presets', async () => {
  freshStore();
  let r = await send({ kind: 'saveGoal', goal: { preset: 'nc150' } });
  assert.ok(r.ok, r.error);
  assert.equal(r.goal.target, 150);
  assert.equal(r.goal.name, 'NeetCode 150');
  r = await send({ kind: 'saveGoal', goal: { preset: 'nc250', name: 'Summer grind' } });
  assert.equal(r.goal.target, 250);
  assert.equal(r.goal.name, 'Summer grind');
});

// ---- rating bar: Esc keeps the solve but schedules no review ----
test('an Accepted problem is held until rated; Esc stores it with no review', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '77', source: 'network', code: 'x' });
  assert.ok(!store.cards?.['two-sum'], 'no card on the verdict alone');
  assert.ok(store.pendingProblems['two-sum']);
  const r = await send({ kind: 'dismissRating', slug: 'two-sum' });
  assert.ok(r.stored);
  assert.ok(!store.pendingProblems['two-sum']);
  const c = store.cards['two-sum'];
  assert.ok(c.noReview, 'stored without a review');
  assert.equal(c.submissions.length, 1);
  assert.equal(c.history.length, 0, 'no grade was given');
  const g = await send({ kind: 'getGoals' });
  assert.equal(g.totalSolved, 1, 'it still counts as solved');
  const d = await send({ kind: 'getDueList' });
  assert.ok(!d.due.some(x => x.slug === 'two-sum') && !d.upcoming.some(x => x.slug === 'two-sum'), 'never in the review lists');
  const v = await send({ kind: 'getGoalView', id: null });
  assert.ok(v.problems.some(p => p.slug === 'two-sum'), 'and it grows on the graph');
});

test('a problem stored with no review joins reviews when you rate it later', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '80', source: 'network' });
  await send({ kind: 'dismissRating', slug: 'two-sum' });
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '81', source: 'network' });
  await send({ kind: 'grade', slug: 'two-sum', title: 'Two Sum', quality: 4, durationMs: 1000, url: URL_TS, factors: { startedAt: Date.now() - 1000 } });
  const c = store.cards['two-sum'];
  assert.ok(!c.noReview);
  assert.equal(c.history.length, 1);
  assert.ok(c.due > Date.now() && c.due < Date.now() + 365 * 864e5, 'scheduled normally');
  assert.equal(c.submissions.length, 2);
});

test('Esc with nothing held is a no-op', async () => {
  freshStore();
  const r = await send({ kind: 'dismissRating', slug: 'coin-change' });
  assert.equal(r.stored, false);
  assert.ok(!store.cards?.['coin-change']);
});

test('rating a held problem turns it into a card with its submissions', async () => {
  freshStore();
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Wrong Answer', submissionId: '78', source: 'network' });
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  const c = store.cards['two-sum'];
  assert.equal(c.submissions.length, 2, 'the WA and the AC both carried over');
  assert.equal(c.history.length, 1);
  assert.ok(!store.pendingProblems['two-sum']);
});

test('Esc on a problem you already track keeps its history', async () => {
  freshStore();
  await acThenGrade({ startedAt: Date.now() - 60e3 });
  await send({ kind: 'recordSubmission', slug: 'two-sum', title: 'Two Sum', url: URL_TS, status: 'Accepted', submissionId: '79', source: 'network' });
  const r = await send({ kind: 'dismissRating', slug: 'two-sum' });
  assert.ok(r.kept);
  assert.equal(store.cards['two-sum'].submissions.length, 2);
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.warn = quiet;
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
