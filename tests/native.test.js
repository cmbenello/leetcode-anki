// Run with:  node tests/native.test.js
// The coach's local helper (native/coach-host.mjs): Chrome's message framing, the
// locked-down claude command line, reading claude's JSON, and one real run of the
// helper process against a stand-in `claude` (no account used).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode, decode, claudeArgs, readResult } from '../native/coach-host.mjs';
import { unpackedId } from '../native/extension-id.mjs';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const HOST = fileURLToPath(new URL('../native/coach-host.mjs', import.meta.url));

test('framing: 4-byte little-endian length then JSON; partial frames wait for the rest', () => {
  const a = encode({ type: 'ping' }), b = encode({ x: 'ü' });
  assert.equal(a.readUInt32LE(0), a.length - 4);
  const both = Buffer.concat([a, b]);
  const r1 = decode(both.subarray(0, a.length + 3));
  assert.deepEqual(r1.messages, [{ type: 'ping' }]);
  assert.equal(r1.rest.length, 3);
  assert.deepEqual(decode(Buffer.concat([r1.rest, both.subarray(a.length + 3)])).messages, [{ x: 'ü' }]);
});

test('claude runs locked down: print mode, JSON out, every tool off, no session, no MCP, the schema', () => {
  const args = claudeArgs({ system: 'S', schema: { type: 'object' } });
  assert.deepEqual(args.slice(0, 2), ['-p', '--output-format']);
  const at = (f) => args[args.indexOf(f) + 1];
  assert.equal(at('--output-format'), 'json');
  assert.equal(at('--tools'), '', 'no tools at all');
  assert.ok(args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'));
  assert.equal(at('--system-prompt'), 'S');
  assert.equal(at('--json-schema'), '{"type":"object"}');
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--model'), 'your default model unless one is asked for');
});

test('reading claude: structured_output first, else the result text; errors say so', () => {
  assert.deepEqual(readResult(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: { a: 1 }, modelUsage: { 'claude-fable-5-2': {} } })),
    { ok: true, plan: { a: 1 }, model: 'claude-fable-5-2' });
  assert.deepEqual(readResult(JSON.stringify({ subtype: 'success', result: '{"b":2}' })).plan, { b: 2 });
  assert.match(readResult(JSON.stringify({ subtype: 'error_max_turns', is_error: true })).error, /couldn’t answer/);
  assert.match(readResult('not json').error, /isn’t JSON/);
});

test('extension id: 32 letters a–p, the same for the same folder', () => {
  const id = unpackedId('/Users/someone/leetcode-anki/extension');
  assert.match(id, /^[a-p]{32}$/);
  assert.equal(id, unpackedId('/Users/someone/leetcode-anki/extension'));
  assert.notEqual(id, unpackedId('/Users/someone/elsewhere/extension'));
});

test('the helper process end to end, with a stand-in claude on PATH', async () => {
  const bin = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const log = join(bin, 'args.json');
  // prints canned JSON, and records its arguments and stdin so we can check them
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0); }
let input = ''; process.stdin.on('data', d => input += d).on('end', () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: { note: 'hello' }, modelUsage: { 'claude-x': {} } }));
});
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const p = spawn(process.execPath, [HOST], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = [];
  let buf = Buffer.alloc(0);
  const got = new Promise((resolve) => p.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    const r = decode(buf); buf = r.rest; replies.push(...r.messages);
    if (replies.length === 2) resolve();
  }));
  p.stdin.write(encode({ type: 'ping' }));
  p.stdin.write(encode({ type: 'coach', system: 'be a coach', prompt: 'plan please', schema: { type: 'object' } }));
  await got;
  p.stdin.end();
  assert.deepEqual(replies[0], { ok: true, version: '9.9.9 (Claude Code)' });
  assert.deepEqual(replies[1], { ok: true, plan: { note: 'hello' }, model: 'claude-x' });
  const seen = JSON.parse(readFileSync(log, 'utf8'));
  assert.equal(seen.input, 'plan please', 'the prompt goes in on stdin');
  assert.equal(seen.args[seen.args.indexOf('--tools') + 1], '');
  assert.ok(seen.cwd.includes('lcanki-coach-'), 'runs in an empty temp folder');
});

let failed = 0;
for (const { name, fn } of tests) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
