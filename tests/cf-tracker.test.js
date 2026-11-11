// Run with:  node tests/cf-tracker.test.js
// Codeforces in the GitHub tracker repo: per-problem folders and the dashboard.
import assert from 'node:assert/strict';
import { langExt, parseSubmissionSource, problemSummary, problemFiles, dashboard, submissionUrl, verdictLabel } from '../extension/lib/cf-tracker.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const T = Date.UTC(2026, 10, 10, 15);
const sub = (id, mins, slug, v, l = 'GNU C++17') => ({ id, t: T + mins * 60e3, slug, v, c: 0, l });
const subs = [
  sub(1, 0, 'cf-1000-A', 'WRONG_ANSWER'), sub(2, 5, 'cf-1000-A', 'COMPILATION_ERROR'), sub(3, 12, 'cf-1000-A', 'OK'),
  sub(4, 30, 'cf-1000-B', 'OK', 'Python 3'), sub(5, 60, 'cf-104114-C', 'TIME_LIMIT_EXCEEDED'),
];
const rows = {
  'cf-1000-A': { slug: 'cf-1000-A', title: 'Alpha | Beta', rating: 1200, tags: ['implementation', 'math'] },
  'cf-1000-B': { slug: 'cf-1000-B', title: 'Bravo', rating: 1650, tags: ['dp'] },
};

test('languages map to file extensions', () => {
  assert.equal(langExt('GNU C++17'), 'cpp');
  assert.equal(langExt('C++20 (GCC 13-64)'), 'cpp');
  assert.equal(langExt('PyPy 3-64'), 'py');
  assert.equal(langExt('Java 21'), 'java');
  assert.equal(langExt('Kotlin 1.9'), 'kt');
  assert.equal(langExt('Rust 2021'), 'rs');
  assert.equal(langExt('GNU C11'), 'c');
  assert.equal(langExt('Something new'), 'txt');
});

test('the code is read off the submission page, entities decoded; anything else gives nothing', () => {
  const html = '<div><pre id="program-source-text" class="prettyprint lang-cpp linenums">#include &lt;bits/stdc++.h&gt;\r\nint main(){ if (a &amp;&amp; b) puts(&quot;hi&quot;); }\r\n</pre></div>';
  assert.equal(parseSubmissionSource(html), '#include <bits/stdc++.h>\nint main(){ if (a && b) puts("hi"); }\n');
  assert.equal(parseSubmissionSource('<html>Just a moment...</html>'), null, 'a challenge page');
  assert.equal(submissionUrl('cf-1000-A', 3), 'https://codeforces.com/contest/1000/submission/3');
  assert.equal(submissionUrl('cf-104114-C', 5), 'https://codeforces.com/gym/104114/submission/5');
});

test('a problem\'s history: first Accepted, wrong tries before it (compile errors don\'t count), time to it', () => {
  const s = problemSummary('cf-1000-A', subs);
  assert.equal(s.ok.id, 3);
  assert.equal(s.wrong, 1);
  assert.equal(s.timeToAcMs, 12 * 60e3);
  assert.equal(problemSummary('cf-104114-C', subs).ok, null);
});

test('a problem folder: README, meta.json, and the solution when it could be read', () => {
  const files = problemFiles(rows['cf-1000-A'], problemSummary('cf-1000-A', subs), { source: 'int main(){}\n', ext: 'cpp' });
  assert.deepEqual(files.map(f => f.path), ['codeforces/1000-A/README.md', 'codeforces/1000-A/meta.json', 'codeforces/1000-A/solution.cpp']);
  const readme = files[0].content;
  assert.match(readme, /^# 1000A · Alpha \| Beta/);
  assert.match(readme, /after 1 wrong submission, 12m after the first/);
  assert.match(readme, /\[solution\.cpp\]\(\.\/solution\.cpp\)/);
  assert.match(readme, /\| Compile error \|/);
  const meta = JSON.parse(files[1].content);
  assert.equal(meta.rating, 1200);
  assert.equal(meta.wrongBeforeAccepted, 1);
  assert.equal(meta.submissions.length, 3);
  const noCode = problemFiles(rows['cf-1000-B'], problemSummary('cf-1000-B', subs));
  assert.equal(noCode.length, 2);
  assert.match(noCode[0].content, /Solution: \[on Codeforces\]\(https:\/\/codeforces\.com\/contest\/1000\/submission\/4\)/);
  assert.match(noCode[0].content, /on the first try/);
});

test('the dashboard: solved count, by rating, tags, curriculum, recent solves linking to folders', () => {
  const md = dashboard(subs, rows, { curriculum: { done: 3, total: 53, current: ['sorting', 'DSU'] }, folders: new Set(['cf-1000-A']), now: T + 3600e3 });
  assert.match(md, /\*\*Solved:\*\* 2 problems \(3 tried, 5 submissions\)/);
  assert.match(md, /\*\*This week:\*\* 2 solved/);
  assert.match(md, /3 of 53 units done · now: sorting, DSU/);
  assert.match(md, /1200 {2}█+ 1/);
  assert.match(md, /1600 {2}█+ 1/);
  assert.match(md, /\[1000A · Alpha \\\| Beta\]\(\.\/1000-A\/\)/, 'a problem with a folder links to it');
  assert.match(md, /\[1000B · Bravo\]\(https:\/\/codeforces\.com\/problemset\/problem\/1000\/B\)/, 'older ones link to Codeforces');
  assert.equal(verdictLabel('OK'), 'Accepted');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
