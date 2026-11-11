// Run with:  node tests/cf-template.test.js
// The "template" button on a Codeforces problem: a starting file with the samples.
import assert from 'node:assert/strict';
import { cfTemplate, looksMultiTest } from '../extension/lib/cf-template.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('several test cases are spotted from the input section', () => {
  assert.equal(looksMultiTest('The first line contains a single integer $$$t$$$ ($$$1 \\le t \\le 10^4$$$) — the number of test cases.'), true);
  assert.equal(looksMultiTest('Each test contains multiple test cases. The first line contains the number of test cases t.'), true);
  assert.equal(looksMultiTest('The first line contains one integer t (1 ≤ t ≤ 100).'), true);
  assert.equal(looksMultiTest('The first line contains two integers n and m.'), false);
  assert.equal(looksMultiTest('The first line contains a single integer n (1 ≤ n ≤ 2·10^5).'), false);
  assert.equal(looksMultiTest(''), false);
});

test('C++: fast IO, a solve(), the t loop only when there are several tests, samples at the bottom', () => {
  const samples = [{ input: '3\n1 2 3', output: '6' }, { input: '1\n5\n', output: '5' }];
  const one = cfTemplate({ lang: 'cpp', id: '1000A', title: 'Alpha', url: 'https://codeforces.com/problemset/problem/1000/A', samples });
  assert.match(one, /^\/\/ 1000A · Alpha\n\/\/ https:\/\/codeforces\.com\/problemset\/problem\/1000\/A\n#include <bits\/stdc\+\+\.h>/);
  assert.match(one, /ios::sync_with_stdio\(false\);\n {4}cin\.tie\(nullptr\);\n {4}solve\(\);\n\}/);
  assert.doesNotMatch(one, /while \(t--\)/);
  assert.match(one, /\/\*\nsample 1 input:\n3\n1 2 3\nexpected output:\n6\n\nsample 2 input:\n1\n5\nexpected output:\n5\n\*\//);
  const multi = cfTemplate({ lang: 'cpp', samples: [], multi: true });
  assert.match(multi, /int t;\n {4}cin >> t;\n {4}while \(t--\) solve\(\);/);
  assert.doesNotMatch(multi, /\/\*/, 'no samples, no comment block');
  assert.doesNotMatch(multi, /^\/\//, 'no header without an id or title');
});

test('Python, for PyPy (the default): bytes input, answers written once at the end, samples as # comments', () => {
  const py = cfTemplate({ id: '1000B', title: 'Beta', samples: [{ input: '2\n', output: 'YES' }], multi: true });
  assert.match(py, /^# 1000B · Beta\n# submit as PyPy 3-64\nimport sys\ninput = sys\.stdin\.buffer\.readline/);
  assert.match(py, /def word\(\):\n {4}return input\(\)\.strip\(\)\.decode\(\)/, 'strings come in as bytes');
  assert.match(py, /def main\(\):\n {4}t = int\(input\(\)\)\n {4}out = \[str\(solve\(\)\) for _ in range\(t\)\]\n {4}sys\.stdout\.write\('\\n'\.join\(out\) \+ '\\n'\)/);
  assert.match(py, /# sample 1 input:\n# 2\n# expected output:\n# YES/);
  assert.match(cfTemplate({ lang: 'python' }), /def main\(\):\n {4}print\(solve\(\)\)/, 'one test: just print it');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
