// Codeforces in the GitHub tracker repo, next to leetcode/ and quant/.
//
//   codeforces/README.md                 the dashboard: solved count, by
//                                        rating, top tags, the ICPC
//                                        curriculum's progress, recent solves
//   codeforces/<contest>-<index>/        one folder per problem solved since
//     README.md, meta.json, solution.*   Codeforces joined the tracker: its
//                                        submissions, and the accepted code
//                                        when your submission page can be read
//
// Older history is in the dashboard but gets no folders: a first sync would
// otherwise fetch hundreds of old submission pages from codeforces.com for
// their code and land your whole history in one commit. The API has no source code,
// so it's read from the submission's page (parseSubmissionSource); when that
// fails, the README links to the submission instead.
// Pure: tested in tests/cf-tracker.test.js. The commits live in background.js.

import { cfUrl, parseCfSlug } from './codeforces.js';
import { dayKeyMs } from './dates.js';

const VERDICT = {
  OK: 'Accepted', WRONG_ANSWER: 'Wrong answer', TIME_LIMIT_EXCEEDED: 'Time limit', MEMORY_LIMIT_EXCEEDED: 'Memory limit',
  RUNTIME_ERROR: 'Runtime error', COMPILATION_ERROR: 'Compile error', IDLENESS_LIMIT_EXCEEDED: 'Idleness limit',
  CHALLENGED: 'Hacked', PARTIAL: 'Partial', SKIPPED: 'Skipped',
};
export const verdictLabel = (v) => VERDICT[v] || String(v || '').toLowerCase().replace(/_/g, ' ');

/** File extension for a Codeforces language name ("GNU C++17", "Python 3", "PyPy 3-64", ...). */
export function langExt(lang = '') {
  const l = String(lang).toLowerCase();
  if (/c\+\+|g\+\+|clang\+\+/.test(l)) return 'cpp';
  if (/pypy|python/.test(l)) return 'py';
  if (/kotlin/.test(l)) return 'kt';
  if (/java/.test(l)) return 'java';
  if (/rust/.test(l)) return 'rs';
  if (/\bgo\b|golang/.test(l)) return 'go';
  if (/c#|mono|\.net/.test(l)) return 'cs';
  if (/javascript|node/.test(l)) return 'js';
  if (/\bgnu c\b|\bc11\b|\bc\b/.test(l)) return 'c';
  if (/haskell/.test(l)) return 'hs';
  if (/ruby/.test(l)) return 'rb';
  return 'txt';
}

/** The submission page for a submission id. */
export function submissionUrl(slug, id) {
  const p = parseCfSlug(slug);
  if (!p) return null;
  return p.contestId >= 100000 ? `https://codeforces.com/gym/${p.contestId}/submission/${id}` : `https://codeforces.com/contest/${p.contestId}/submission/${id}`;
}

/** The code out of a submission page's HTML, or null when it isn't there (hidden, a challenge page, …). */
export function parseSubmissionSource(html) {
  const m = /<pre[^>]*id="program-source-text"[^>]*>([\s\S]*?)<\/pre>/.exec(String(html || ''));
  if (!m) return null;
  const decoded = m[1]
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\r\n/g, '\n');
  return decoded.trim() ? `${decoded.replace(/\s+$/, '')}\n` : null;
}

const day = (t) => dayKeyMs(t);                       // LOCAL day, like everything else
const stamp = (t) => { const d = new Date(t); return `${day(t)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const mins = (ms) => (ms == null ? '—' : ms < 60e3 ? '<1m' : ms < 3600e3 ? `${Math.round(ms / 60e3)}m` : `${(ms / 3600e3).toFixed(1)}h`);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');

/** One problem's history: its submissions oldest first, the first Accepted, tries before it, time from first try to it. */
export function problemSummary(slug, subs) {
  const mine = subs.filter(s => s.slug === slug).sort((a, b) => a.t - b.t);
  const okAt = mine.findIndex(s => s.v === 'OK');
  const ok = okAt >= 0 ? mine[okAt] : null;
  const wrong = okAt >= 0 ? mine.slice(0, okAt).filter(s => s.v !== 'COMPILATION_ERROR').length : null;
  return { slug, subs: mine, ok, wrong, timeToAcMs: ok ? ok.t - mine[0].t : null };
}

/** The files for one solved problem's folder (the solution is added by the caller when it could be read). */
export function problemFiles(row, summary, { source = null, ext = 'txt' } = {}) {
  const p = parseCfSlug(row.slug);
  const dir = `codeforces/${p.contestId}-${p.index}`;
  const url = cfUrl(row.slug);
  const subUrl = summary.ok ? submissionUrl(row.slug, summary.ok.id) : null;
  const meta = {
    id: `${p.contestId}${p.index}`, contestId: p.contestId, index: p.index, title: row.title, rating: row.rating ?? null,
    tags: row.tags || [], url, solvedAt: summary.ok ? new Date(summary.ok.t).toISOString() : null,
    wrongBeforeAccepted: summary.wrong, timeToAcceptedMinutes: summary.timeToAcMs == null ? null : Math.round(summary.timeToAcMs / 60e3),
    submissions: summary.subs.map(s => ({ id: s.id, at: new Date(s.t).toISOString(), verdict: s.v, language: s.l || null })),
  };
  const lines = [
    `# ${p.contestId}${p.index} · ${row.title}`,
    '',
    `[Open on Codeforces](${url})${row.rating ? ` · rated ${row.rating}` : ''}${(row.tags || []).length ? ` · ${row.tags.join(', ')}` : ''}`,
    '',
    summary.ok
      ? `Accepted ${stamp(summary.ok.t)}${summary.wrong ? ` after ${summary.wrong} wrong submission${summary.wrong === 1 ? '' : 's'}` : ' on the first try'}${summary.timeToAcMs ? `, ${mins(summary.timeToAcMs)} after the first` : ''}.`
      : 'Not solved yet.',
    '',
    source ? `Solution: [solution.${ext}](./solution.${ext})` : subUrl ? `Solution: [on Codeforces](${subUrl})` : '',
    '',
    '## Submissions',
    '',
    '| When | Verdict | Language |',
    '| --- | --- | --- |',
    ...summary.subs.map(s => `| ${stamp(s.t)} | ${verdictLabel(s.v)} | ${cell(s.l || '—')} |`),
    '',
    '---',
    '_Auto-generated by the LeetCode Anki extension from your Codeforces submissions._',
  ];
  const files = [
    { path: `${dir}/README.md`, content: lines.filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n') + '\n' },
    { path: `${dir}/meta.json`, content: JSON.stringify(meta, null, 2) + '\n' },
  ];
  if (source) files.push({ path: `${dir}/solution.${ext}`, content: source });
  return files;
}

/**
 * The codeforces/README.md dashboard.
 * subs: every stored submission   bySlug: catalog rows   curriculum: { done, total, current: [labels] } or null
 * folders: problem slugs that have a folder in the repo (linked in the table)
 */
export function dashboard(subs, bySlug, { curriculum = null, folders = new Set(), now = Date.now() } = {}) {
  const firstOk = {};
  for (const s of [...subs].sort((a, b) => a.t - b.t)) if (s.v === 'OK' && !firstOk[s.slug]) firstOk[s.slug] = s;
  const solved = Object.keys(firstOk);
  const tried = new Set(subs.map(s => s.slug));
  const bands = {};
  for (const sl of solved) { const r = bySlug[sl]?.rating; const b = r ? Math.floor(r / 200) * 200 : null; bands[b ?? 'unrated'] = (bands[b ?? 'unrated'] || 0) + 1; }
  const tags = {};
  for (const sl of solved) for (const t of bySlug[sl]?.tags || []) tags[t] = (tags[t] || 0) + 1;
  const week = solved.filter(sl => firstOk[sl].t >= now - 7 * 864e5).length;
  const recent = solved.sort((a, b) => firstOk[b].t - firstOk[a].t).slice(0, 30);
  const maxBand = Math.max(1, ...Object.values(bands));
  const bar = (n) => '█'.repeat(Math.max(1, Math.round((n / maxBand) * 20)));
  const lines = [
    '# Codeforces',
    '',
    `- **Solved:** ${solved.length} problem${solved.length === 1 ? '' : 's'} (${tried.size} tried, ${subs.length} submissions)`,
    `- **This week:** ${week} solved`,
    ...(curriculum ? [`- **ICPC curriculum:** ${curriculum.done} of ${curriculum.total} units done${curriculum.current?.length ? ` · now: ${curriculum.current.join(', ')}` : ''}`] : []),
    '',
    '## By rating',
    '',
    '```',
    ...Object.keys(bands).filter(k => k !== 'unrated').map(Number).sort((a, b) => a - b).map(b => `${String(b).padStart(4)}  ${bar(bands[b])} ${bands[b]}`),
    ...(bands.unrated ? [` n/a  ${bar(bands.unrated)} ${bands.unrated}`] : []),
    '```',
    '',
    '## Top tags',
    '',
    Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `${t} (${n})`).join(' · ') || '—',
    '',
    '## Recent solves',
    '',
    '| Solved | Problem | Rating | Tags |',
    '| --- | --- | --- | --- |',
    ...recent.map(sl => {
      const row = bySlug[sl] || {}, p = parseCfSlug(sl);
      const name = `${p.contestId}${p.index} · ${cell(row.title || sl)}`;
      const link = folders.has(sl) ? `[${name}](./${p.contestId}-${p.index}/)` : `[${name}](${cfUrl(sl)})`;
      return `| ${day(firstOk[sl].t)} | ${link} | ${row.rating ?? '—'} | ${cell((row.tags || []).slice(0, 3).join(', '))} |`;
    }),
    '',
    '---',
    '_Auto-generated by the LeetCode Anki extension from your Codeforces submissions._',
  ];
  return lines.join('\n') + '\n';
}
