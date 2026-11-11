// Run with:  node tests/coach.test.js
// The ICPC coach: what goes to Claude, and how its plan is checked before the extension uses it.
import assert from 'node:assert/strict';
import { coachInput, validatePlan, coachMessage, helperError, clipWords, clipSentences, shortLabel, PLAN_SCHEMA, COACH_SYSTEM, coachSystem } from '../extension/lib/coach.js';
import { LC_UNITS } from '../extension/lib/curriculum.js';
import { curriculumState } from '../extension/lib/curriculum.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const NOW = Date.UTC(2026, 10, 10, 12);
const known = { cfTags: new Set(['dp', 'implementation', 'greedy']), lcTags: new Set(['dynamic-programming', 'array']),
                candidateIds: new Set(['cf-1-A', 'cf-2-B', 'two-sum', 'cf-3-C']), now: NOW, n: 4 };

test('a good plan comes through; unknown units, tags and problems are dropped, numbers clamped', () => {
  const v = validatePlan({
    note: 'You rush DP transitions.  Slow down.',
    weaknesses: [{ area: 'DP state design', evidence: 'WA twice on Frog 2 and Vacation' }],
    focus: ['dp1', 'not-a-unit', 'drill-dp-states'],
    need: [{ unit: 'dp1', solves: 40, why: 'shaky' }, { unit: 'nope', solves: 4, why: '' }, { unit: 'impl', solves: 1, why: 'strong' }],
    drills: [
      { key: 'DP states', label: 'DP: state design', parent: 'dp1', cfTags: ['dp', 'made-up'], lcTags: [], low: 1300, high: 1200, solves: 9, why: 'two WAs' },
      { key: 'x', label: 'bad parent', parent: 'nope', cfTags: ['dp'], lcTags: [], low: 1000, high: 1400, solves: 3, why: '' },
      { key: 'y', label: 'no real tags', parent: 'impl', cfTags: ['made-up'], lcTags: [], low: 900, high: 1100, solves: 3, why: '' },
    ],
    picks: [{ id: 'cf-1-A', slot: 'learn' }, { id: 'hallucinated-9', slot: 'learn' },
            { id: 'cf-1-A', slot: 'learn' }, { id: 'cf-2-B', slot: 'weird' }],
  }, known);
  assert.equal(v.note, 'You rush DP transitions. Slow down.');
  assert.deepEqual(v.need, { dp1: 10, impl: 3 }, 'clamped to 3–10, unknown unit dropped');
  assert.equal(v.drills.length, 1);
  const d = v.drills[0];
  assert.equal(d.key, 'drill-dp-states');
  assert.deepEqual(d.cf, ['dp'], 'made-up tags dropped');
  assert.deepEqual(d.band, [1300, 1400], 'high kept above low');
  assert.equal(d.need, 6, 'drills are short');
  assert.deepEqual(d.after, ['dp1']);
  assert.deepEqual(v.focus, ['dp1', 'drill-dp-states'], 'a drill it made can be the focus');
  assert.deepEqual(v.picks, [{ id: 'cf-1-A', slot: 'learn' }, { id: 'cf-2-B', slot: 'learn' }], 'only shortlist ids, no repeats, nothing said about them');
});

test('a drill keeps its start date across plans, so only solves since it was added count', () => {
  const raw = { note: '', weaknesses: [], focus: [], need: [], picks: [],
                drills: [{ key: 'dp states', label: 'DP: state design', parent: 'dp1', cfTags: ['dp'], lcTags: [], low: 1300, high: 1600, solves: 3, why: '' }] };
  const first = validatePlan(raw, { ...known, now: NOW - 864e5 });
  const second = validatePlan(raw, { ...known, prevDrills: first.drills });
  assert.equal(second.drills[0].since, NOW - 864e5);
});

test('the plan shapes the curriculum: focus, a raised target, and a drill that counts its own solves', () => {
  const plan = validatePlan({ note: '', weaknesses: [], picks: [],
    focus: ['drill-impl-edges'], need: [{ unit: 'impl', solves: 7, why: '' }],
    drills: [{ key: 'impl edges', label: 'edge cases', parent: 'impl', cfTags: ['implementation'], lcTags: [], low: 800, high: 1200, solves: 2, why: 'n=1 bugs' }] }, known);
  const solve = (slug, rating, t) => ({ slug, site: 'codeforces', rating, cfTags: ['implementation'], t });
  const solves = [solve('a', 900, NOW), solve('b', 1100, NOW), solve('c', 1150, NOW), solve('d', 1000, NOW), solve('e', 1180, NOW)];
  const plain = curriculumState(solves);
  assert.equal(plain.units.find(u => u.key === 'impl').done, true, '5 solves finish it by default');
  const s = curriculumState(solves, { drills: plan.drills, need: plan.need, focus: plan.focus });
  const impl = s.units.find(u => u.key === 'impl');
  assert.equal(impl.need, 7);
  assert.equal(impl.done, false, 'the coach raised the bar to 7');
  const drill = s.units.find(u => u.key === 'drill-impl-edges');
  assert.ok(drill.open && drill.done, 'its 2 solves are in (since it was added now)');
  assert.deepEqual(s.current, ['impl'], 'a finished drill drops out of focus; the rules fill in');
});

test('what goes to Claude: progress, attempts and a shortlist, nothing personal', () => {
  const state = curriculumState([]);
  const input = coachInput({ state, attempts: [{ title: 'Two Sum', site: 'leetcode', difficulty: 'Easy', rating: 950, tags: ['array'],
    correct: 1, fails: 1, failedRuns: 2, seconds: 600, felt: 3, t: NOW - 864e5 }],
    candidates: [{ id: 'cf-1-A', title: 'A', site: 'codeforces', rating: 1000, tags: ['implementation'], unit: 'impl', p: 0.654 }], n: 4, now: NOW });
  assert.equal(input.units.length, 53);
  assert.equal(input.units[0].status, 'now');
  assert.deepEqual(input.recentAttempts[0], { problem: 'Two Sum', site: 'leetcode', rating: 950, difficulty: 'Easy', tags: ['array'], solved: true,
    wrongSubmissions: 1, failedRuns: 2, minutes: 10, felt: 3, peekedEditorial: false, hints: 0, daysAgo: 1 });
  assert.equal(input.shortlist[0].predictedChance, 0.65);
  const text = JSON.stringify(input);
  assert.ok(!/@|token|handle|github/i.test(text), 'no emails, tokens or handles');
});

test('the message for the helper: the coach prompt, the plan schema, the summary as JSON', () => {
  const m = coachMessage({ x: 1 });
  assert.equal(m.type, 'coach');
  assert.equal(m.model, 'opus', 'Opus unless Options says otherwise');
  assert.equal(coachMessage({}, 'sonnet').model, 'sonnet');
  assert.equal(coachMessage({}, 'fable').model, 'opus', 'only the models Options offers');
  assert.equal(m.system, COACH_SYSTEM);
  assert.equal(m.schema, PLAN_SCHEMA);
  assert.ok(m.prompt.endsWith('{"x":1}'));
  const walk = (o) => { if (o?.type === 'object') { assert.equal(o.additionalProperties, false); Object.values(o.properties).forEach(walk); } if (o?.items) walk(o.items); };
  walk(PLAN_SCHEMA);
});

test('long text is cut at sentences and words, never mid-word; drill names fit the tree', () => {
  const note = 'One two three. Four five six seven. ' + 'x '.repeat(400);
  assert.equal(clipSentences(note, 60), 'One two three. Four five six seven.');
  assert.equal(clipWords('Heap simulation and custom comparators', 26), 'Heap simulation and…');
  assert.equal(shortLabel('First-try accepted: careful implementation'), 'First-try accepted');
  assert.equal(shortLabel('Backtracking and bitmask overlap'), 'Backtracking and bitmask…');
  assert.equal(shortLabel('reading input'), 'reading input');
});

test('no spoilers: picks carry no description, and the coach is told never to hint at them', () => {
  assert.deepEqual(Object.keys(PLAN_SCHEMA.properties.picks.items.properties).sort(), ['id', 'slot']);
  assert.match(COACH_SYSTEM, /Never describe, summarise or hint at what an assigned/);
});

test('helper problems read as what to do about them', () => {
  assert.match(helperError('Specified native messaging host not found.'), /install\.sh/);
  assert.match(helperError('Access to the specified native messaging host is forbidden.'), /doesn’t know this extension/);
  assert.match(helperError('Native host has exited.'), /stopped/);
});

test('LeetCode only (the default): an interview coach, and a plan can\'t use a unit that\'s left out', () => {
  assert.match(COACH_SYSTEM, /LeetCode for coding interviews/);
  assert.doesNotMatch(COACH_SYSTEM, /ICPC|Codeforces and\/or/);
  assert.match(coachSystem({ codeforces: true }), /preparing for the ICPC/);
  assert.equal(coachMessage({}, 'opus', { codeforces: true }).system, coachSystem({ codeforces: true }));
  const v = validatePlan({ note: '', weaknesses: [], picks: [], focus: ['flows', 'dp1'],
    need: [{ unit: 'fft', solves: 4, why: '' }, { unit: 'dp1', solves: 6, why: '' }],
    drills: [{ key: 'm', label: 'matching', parent: 'flows', cfTags: [], lcTags: ['array'], low: 2000, high: 2400, solves: 3, why: '' }] },
    { ...known, units: LC_UNITS });
  assert.deepEqual(v.need, { dp1: 6 }, 'fft is left out');
  assert.equal(v.drills.length, 0, 'no drill off a left-out unit');
  assert.deepEqual(v.focus, ['dp1']);
  assert.equal(coachInput({ state: { units: [], current: [] } }).student.goal.includes('LeetCode'), true);
});

test('the coach hears what tripped them up and their first-try rate', () => {
  const input = coachInput({ state: { units: [], current: [] },
    attempts: [{ title: 'Two Sum', site: 'leetcode', correct: 1, fails: 1, mistakes: ['edge case', 'typo'], t: NOW - 3600e3 },
               { title: 'Clean', site: 'leetcode', correct: 1, fails: 0, mistakes: [], t: NOW - 1800e3 },
               { title: 'Spiral', site: 'leetcode', correct: 0, accepted: true, peeked: true, fails: 0, t: NOW - 900e3 },
               { title: 'Left', site: 'leetcode', correct: 0, accepted: false, fails: 2, t: NOW - 600e3 }],
    accuracy: { week: { rate: 0.7123 }, prev: { rate: null }, mistakes: [{ label: 'edge case', n: 3 }, { label: 'typo', n: 1 }] }, now: NOW });
  assert.deepEqual(input.recentAttempts[0].trippedUpBy, ['edge case', 'typo'], 'every slip they picked');
  assert.equal('trippedUpBy' in input.recentAttempts[1], false, 'left out when there were none');
  assert.deepEqual([input.recentAttempts[2].solved, input.recentAttempts[2].peekedEditorial], [true, true],
    'Accepted after a peek: solved, with the peek noted (not "gave up")');
  assert.equal(input.recentAttempts[3].solved, false);
  assert.deepEqual(input.accuracy, { firstTryThisWeek: 0.71, firstTryLastWeek: null, trippedUpBy30Days: { 'edge case': 3, typo: 1 } });
  assert.match(COACH_SYSTEM, /what the student said tripped them up/);
  assert.equal(coachInput({ state: { units: [], current: [] } }).accuracy, undefined, 'nothing sent when there is nothing');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
