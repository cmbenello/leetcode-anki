// Run with:  node tests/coach.test.js
// The ICPC coach: what goes to Claude, and how its plan is checked before the extension uses it.
import assert from 'node:assert/strict';
import { coachInput, validatePlan, coachRequest, parseCoachResponse, callCoach, PLAN_SCHEMA, COACH_MODEL } from '../extension/lib/coach.js';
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
    picks: [{ id: 'cf-1-A', slot: 'learn', why: 'transitions' }, { id: 'hallucinated-9', slot: 'learn', why: '' },
            { id: 'cf-1-A', slot: 'learn', why: 'dupe' }, { id: 'cf-2-B', slot: 'weird', why: '' }],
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
  assert.deepEqual(v.picks.map(p => [p.id, p.slot]), [['cf-1-A', 'learn'], ['cf-2-B', 'learn']], 'only shortlist ids, no repeats');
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
  assert.equal(input.units.length, 23);
  assert.equal(input.units[0].status, 'now');
  assert.deepEqual(input.recentAttempts[0], { problem: 'Two Sum', site: 'leetcode', rating: 950, difficulty: 'Easy', tags: ['array'], solved: true,
    wrongSubmissions: 1, failedRuns: 2, minutes: 10, felt: 3, peekedEditorial: false, hints: 0, daysAgo: 1 });
  assert.equal(input.shortlist[0].predictedChance, 0.65);
  const text = JSON.stringify(input);
  assert.ok(!/@|token|handle|github/i.test(text), 'no emails, tokens or handles');
});

test('the request: Opus 5.5, structured output in the plan schema, server-side fallback, no sampling knobs', () => {
  const body = coachRequest({ x: 1 });
  assert.equal(body.model, COACH_MODEL);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: PLAN_SCHEMA });
  assert.equal(body.fallbacks, 'default');
  for (const k of ['temperature', 'top_p', 'top_k', 'thinking']) assert.ok(!(k in body), `no ${k}`);
  const walk = (o) => { if (o?.type === 'object') { assert.equal(o.additionalProperties, false); Object.values(o.properties).forEach(walk); } if (o?.items) walk(o.items); };
  walk(PLAN_SCHEMA);
});

test('responses: refusals and cut-off answers become readable errors', async () => {
  assert.throws(() => parseCoachResponse({ stop_reason: 'refusal', content: [] }), /declined/);
  assert.throws(() => parseCoachResponse({ stop_reason: 'max_tokens', content: [] }), /ran out of room/);
  assert.deepEqual(parseCoachResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"note":"hi"}' }] }), { note: 'hi' });
  let sent;
  const ok = await callCoach('sk-test', { a: 1 }, { fetchImpl: async (url, init) => {
    sent = { url, init };
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"note":"ok"}' }] }) };
  } });
  assert.deepEqual(ok, { note: 'ok' });
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.init.headers['x-api-key'], 'sk-test');
  assert.equal(sent.init.headers['anthropic-version'], '2026-10-21');
  assert.equal(sent.init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  await assert.rejects(callCoach('bad', {}, { fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) }) }),
    /API key was rejected/);
  await assert.rejects(callCoach('k', {}, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), /offline/);
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
