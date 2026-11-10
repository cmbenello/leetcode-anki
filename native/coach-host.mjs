#!/usr/bin/env node
// The ICPC coach's local helper: Chrome starts this when the extension asks
// (native messaging), it runs your `claude` CLI once, and hands back the plan.
// No API key: it uses whatever account your Claude Code is logged in with.
//
// Protocol (Chrome native messaging): each message is a 4-byte little-endian
// length, then that many bytes of UTF-8 JSON, on stdin / stdout.
//   { type: 'ping' }                              → { ok, version }
//   { type: 'coach', system, prompt, schema, model? } → { ok, plan, model } | { ok: false, error }
//
// The claude run is locked down: every tool is off (it only thinks and
// answers, it can't read or write files or run anything), no MCP servers,
// no saved session, in an empty temp folder so no project's CLAUDE.md is
// picked up, and the answer must match the plan's JSON schema.
// Installed by native/install.sh. Node only, no dependencies.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOST_NAME = 'com.leetcode_anki.coach';
const TIMEOUT_MS = 5 * 60e3;

/** One native-messaging frame. */
export function encode(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** Pull complete frames off a buffer: → { messages, rest } */
export function decode(buf) {
  const messages = [];
  let off = 0;
  while (buf.length - off >= 4) {
    const len = buf.readUInt32LE(off);
    if (buf.length - off - 4 < len) break;
    messages.push(JSON.parse(buf.subarray(off + 4, off + 4 + len).toString('utf8')));
    off += 4 + len;
  }
  return { messages, rest: buf.subarray(off) };
}

/** The claude arguments for one coaching run (the prompt goes in on stdin). */
export function claudeArgs({ system, schema, model }) {
  const args = ['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--strict-mcp-config'];
  if (system) args.push('--system-prompt', String(system));
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  if (model) args.push('--model', String(model));
  return args;
}

/** The plan (or an error) out of claude's --output-format json result. */
export function readResult(stdout) {
  let j;
  try { j = JSON.parse(stdout); } catch (e) { return { ok: false, error: 'claude printed something that isn’t JSON' }; }
  if (j.is_error || j.subtype !== 'success') {
    return { ok: false, error: `claude couldn’t answer (${j.subtype || 'error'}${j.api_error_status ? `, ${j.api_error_status}` : ''})` };
  }
  let plan = j.structured_output;
  if (plan == null && typeof j.result === 'string') { try { plan = JSON.parse(j.result); } catch (e) { /* not JSON */ } }
  if (!plan || typeof plan !== 'object') return { ok: false, error: 'claude answered without a plan' };
  return { ok: true, plan, model: Object.keys(j.modelUsage || {})[0] || null };
}

function run(cmd, args, { input = '', cwd } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    const p = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { if (!done) { p.kill('SIGTERM'); resolve({ code: -1, out, err: 'timed out' }); done = true; } }, TIMEOUT_MS);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { if (!done) { clearTimeout(timer); done = true; resolve({ code: -1, out, err: e.code === 'ENOENT' ? 'the claude command wasn’t found' : e.message }); } });
    p.on('close', (code) => { if (!done) { clearTimeout(timer); done = true; resolve({ code, out, err }); } });
    p.stdin.end(input);
  });
}

async function handle(msg) {
  if (msg?.type === 'ping') {
    const r = await run('claude', ['--version']);
    return r.code === 0 ? { ok: true, version: r.out.trim() } : { ok: false, error: r.err.trim() || 'claude --version failed' };
  }
  if (msg?.type === 'coach') {
    const cwd = mkdtempSync(join(tmpdir(), 'lcanki-coach-'));
    try {
      const r = await run('claude', claudeArgs(msg), { input: String(msg.prompt || ''), cwd });
      if (r.code !== 0 && !r.out) return { ok: false, error: (r.err || `claude exited with ${r.code}`).trim().slice(0, 300) };
      return readResult(r.out);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
  return { ok: false, error: 'unknown request' };
}

function main() {
  let buf = Buffer.alloc(0);
  process.stdin.on('data', async (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const { messages, rest } = decode(buf);
    buf = rest;
    for (const m of messages) {
      let res;
      try { res = await handle(m); } catch (e) { res = { ok: false, error: e.message }; }
      process.stdout.write(encode(res));
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
