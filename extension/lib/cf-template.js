// A starting file for a Codeforces problem: the "template" button on the
// problem page copies it. Python (for PyPy) by default, or C++. Codeforces reads stdin and writes stdout (no
// function to fill in, unlike LeetCode), so the template is the boilerplate
// you'd otherwise type every time: fast input/output, a solve() to write,
// the test-case loop when the statement has several tests, and the samples
// at the bottom as a comment to check against.
// Pure: tested in tests/cf-template.test.js; loaded by content/codeforces.js.

/** Does the statement read several test cases ("the first line contains a single integer t")? */
export function looksMultiTest(inputSpec = '') {
  const s = String(inputSpec).replace(/\$+/g, '').toLowerCase();
  return /number of test cases/.test(s)
    || /first line contains (one|a single|an) integer t\b/.test(s)
    || /first line (of the input )?contains (one|a single|an) integer t \(/.test(s);
}

function commentBlock(lines, lang) {
  if (lang === 'python') return lines.map(l => (l ? `# ${l}` : '#')).join('\n');
  return ['/*', ...lines, '*/'].join('\n');
}

/**
 * lang: 'python' | 'cpp'   samples: [{ input, output }]   multi: several test cases
 * → the file's text
 */
export function cfTemplate({ lang = 'python', id = '', title = '', url = '', samples = [], multi = false } = {}) {
  const head = [`${id}${id && title ? ' · ' : ''}${title}`.trim(), url].filter(Boolean);
  const sampleLines = [];
  samples.forEach((s, i) => {
    if (i) sampleLines.push('');
    sampleLines.push(`sample ${i + 1} input:`, ...String(s.input || '').replace(/\s+$/, '').split('\n'));
    sampleLines.push('expected output:', ...String(s.output || '').replace(/\s+$/, '').split('\n'));
  });
  if (lang === 'python') {
    // Written for PyPy (submit as PyPy 3-64): bytes input is the fast one
    // (int() takes bytes; strings need .decode()), and one write at the end
    // instead of a print per line, which is what makes Python TLE on big outputs.
    return [
      ...head.map(l => `# ${l}`),
      '# submit as PyPy 3-64',
      'import sys',
      'input = sys.stdin.buffer.readline',
      '',
      '',
      'def ints():',
      '    return list(map(int, input().split()))',
      '',
      '',
      'def word():',
      '    return input().strip().decode()',
      '',
      '',
      'def solve():',
      '    n = int(input())',
      '    a = ints()',
      '    ans = 0',
      '    ',
      '    return ans',
      '',
      '',
      'def main():',
      ...(multi
        ? ['    t = int(input())', '    out = [str(solve()) for _ in range(t)]', "    sys.stdout.write('\\n'.join(out) + '\\n')"]
        : ['    print(solve())']),
      '',
      '',
      'main()',
      ...(sampleLines.length ? ['', commentBlock(sampleLines, 'python')] : []),
      '',
    ].join('\n');
  }
  return [
    ...head.map(l => `// ${l}`),
    '#include <bits/stdc++.h>',
    'using namespace std;',
    'using ll = long long;',
    '',
    'void solve() {',
    '    int n;',
    '    cin >> n;',
    '    ',
    '}',
    '',
    'int main() {',
    '    ios::sync_with_stdio(false);',
    '    cin.tie(nullptr);',
    ...(multi ? ['    int t;', '    cin >> t;', '    while (t--) solve();'] : ['    solve();']),
    '}',
    ...(sampleLines.length ? ['', commentBlock(sampleLines, 'cpp')] : []),
    '',
  ].join('\n');
}
