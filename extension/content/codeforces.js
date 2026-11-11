// The Codeforces companion, like the LeetCode one.
//
//   problem page   a small bar: how long since you opened the problem (a
//                  sitting ends after 3 hours away; click it to restart),
//                  and "template", which
//                  copies a starting file (Python for PyPy, or C++: Options)
//                  with the samples at the bottom (lib/cf-template.js)
//   submitting     spotted from the problem page's sidebar, the submit page,
//                  or landing on your submissions just after; the extension
//                  then watches that submission's verdict through the
//                  Codeforces API (background.js watchCf)
//   the verdict    Accepted brings up the rating card: how hard it felt,
//                  1 (easy) to 4 (hard), S to star, Esc to close, the same
//                  keys as on LeetCode; anything else is a quiet note
//                  ("Wrong answer on test 4")
//
// Codeforces has no judge endpoint to read like LeetCode's, so verdicts come
// from the public API (user.status for your handle in Options).

(async () => {
  if (window.__lcankiCf) return;
  window.__lcankiCf = true;
  // Codeforces is opt-in (Options → Codeforces): off, this page is left alone
  try { if ((await chrome.storage.local.get('settings')).settings?.cfEnabled !== true) return; } catch (e) { return; }

  const PROBLEM_RE = [
    /^\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/,
    /^\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/,
    /^\/gym\/(\d+)\/problem\/([A-Za-z0-9]+)/,
    /^\/group\/[^/]+\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/,
  ];
  const slugOf = (c, i) => `cf-${c}-${String(i).toUpperCase()}`;
  function problemFromPath(path) {
    for (const re of PROBLEM_RE) {
      const m = re.exec(path);
      if (m) return { contestId: Number(m[1]), index: m[2].toUpperCase(), slug: slugOf(m[1], m[2]) };
    }
    return null;
  }
  const send = (kind, payload = {}) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage({ kind, ...payload }, (r) => { void chrome.runtime.lastError; resolve(r); }); }
    catch (e) { resolve(null); }
  });
  const OPENED_KEY = 'cfOpened';             // { [slug]: { at, seen } }: when this sitting began
  const SITTING_GAP = 3 * 3600e3;
  const JUST_SUBMITTED = 'lcanki.cfSubmitted';
  const prob = problemFromPath(location.pathname);

  // ------------------------------------------------------------- the bar ----
  let bar = null;
  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'lcanki-cf';
    bar.innerHTML = `
      <button type="button" class="lcf-clock" title="Time on this problem. Click to restart the clock" aria-label="Restart the clock"><span class="lcf-ico" aria-hidden="true"><i>◷</i><i>↺</i></span> <span class="lcf-t"></span></button>
      <button type="button" class="lcf-template" title="Copy a starting file with the samples">template</button>
      <span class="lcf-status" hidden></span>
      <button type="button" class="lcf-hide" title="Hide" aria-label="Hide">×</button>`;
    document.body.appendChild(bar);
    bar.querySelector('.lcf-hide').addEventListener('click', () => { bar.hidden = true; });
    return bar;
  }
  function setStatus(text) {
    ensureBar();
    const el = bar.querySelector('.lcf-status');
    el.textContent = text || '';
    el.hidden = !text;
    bar.hidden = false;
  }
  const fmt = (ms) => {
    const m = Math.max(0, Math.floor(ms / 60000));
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  };

  async function startProblem() {
    const now = Date.now();
    let all = {};
    try { all = (await chrome.storage.local.get(OPENED_KEY))[OPENED_KEY] || {}; } catch (e) { return; }
    let o = all[prob.slug];
    if (!o || now - (o.seen || o.at) > SITTING_GAP) o = { at: now, seen: now };   // a new sitting
    o.seen = now;
    all[prob.slug] = o;
    for (const [k, v] of Object.entries(all)) if (now - (v.seen || v.at) > 7 * 864e5) delete all[k];
    try { await chrome.storage.local.set({ [OPENED_KEY]: all }); } catch (e) { /* extension reloaded */ }
    ensureBar();
    const clock = bar.querySelector('.lcf-clock .lcf-t');
    const tick = () => { clock.textContent = fmt(Date.now() - o.at); };
    tick();
    setInterval(tick, 30e3);
    // restart: got distracted, or set things up first. The Accepted card's
    // time counts from here too (background.js reads cfOpened.at).
    bar.querySelector('.lcf-clock').addEventListener('click', async () => {
      const t = Date.now();
      o = { at: t, seen: t };
      tick();
      try {
        const cur = (await chrome.storage.local.get(OPENED_KEY))[OPENED_KEY] || {};
        cur[prob.slug] = o;
        await chrome.storage.local.set({ [OPENED_KEY]: cur });
      } catch (e) { /* extension reloaded */ }
    });
    // still here: keep the sitting going while the tab is open and seen
    setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const cur = (await chrome.storage.local.get(OPENED_KEY))[OPENED_KEY] || {};
        if (cur[prob.slug]) { cur[prob.slug].seen = Date.now(); await chrome.storage.local.set({ [OPENED_KEY]: cur }); }
      } catch (e) { /* extension reloaded */ }
    }, 120e3);
    bar.querySelector('.lcf-template').addEventListener('click', copyTemplate);
  }

  // ------------------------------------------------------------ template ----
  const preText = (pre) => {
    if (!pre) return '';
    const lines = pre.querySelectorAll('.test-example-line');
    return lines.length ? [...lines].map(l => l.textContent).join('\n') : (pre.innerText || pre.textContent || '');
  };
  async function copyTemplate(e) {
    const btn = e.currentTarget;
    let lang = 'python';
    try { lang = (await chrome.storage.local.get('settings')).settings?.cfTemplate || 'python'; } catch (err) { /* default */ }
    let mod;
    try { mod = await import(chrome.runtime.getURL('lib/cf-template.js')); } catch (err) { btn.textContent = 'reload the page'; return; }
    const header = document.querySelector('.problem-statement .header .title')?.textContent || '';
    const title = header.replace(/^\s*[A-Z][0-9]?\.\s*/, '').trim();
    const samples = [];
    for (const st of document.querySelectorAll('.problem-statement .sample-test')) {
      const ins = st.querySelectorAll('.input pre'), outs = st.querySelectorAll('.output pre');
      ins.forEach((p, i) => samples.push({ input: preText(p).trim(), output: preText(outs[i]).trim() }));
    }
    const text = mod.cfTemplate({
      lang, id: `${prob.contestId}${prob.index}`, title, url: location.href.split('?')[0], samples,
      multi: mod.looksMultiTest(document.querySelector('.problem-statement .input-specification')?.textContent || ''),
    });
    btn.textContent = (await copyText(text)) ? 'copied ✓' : 'couldn’t copy';
    setTimeout(() => { btn.textContent = 'template'; }, 1600);
  }

  // the Clipboard API, or the old way if the page's permissions policy says no
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (err) { /* fall back */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    ta.remove();
    return ok;
  }

  // ---------------------------------------------------------- submitting ----
  function slugFromForm(f) {
    const code = f.querySelector('[name="submittedProblemCode"]')?.value?.trim();
    if (code) { const m = /^(\d+)([A-Za-z][0-9]?)$/.exec(code); if (m) return slugOf(m[1], m[2]); }
    const idx = f.querySelector('[name="submittedProblemIndex"]')?.value?.trim();
    const c = /\/(?:contest|gym)\/(\d+)/.exec(location.pathname)?.[1];
    if (idx && c) return slugOf(c, idx);
    return prob?.slug || null;
  }
  document.addEventListener('submit', (e) => {
    const f = e.target;
    if (!(f instanceof HTMLFormElement)) return;
    const action = f.getAttribute('action') || '';
    if (!/submit/i.test(action) && !/\/submit/.test(location.pathname)) return;
    const mark = { slug: slugFromForm(f), at: Date.now() };
    try { sessionStorage.setItem(JUST_SUBMITTED, JSON.stringify(mark)); } catch (err) { /* fine */ }
    send('cfSubmitted', mark);
  }, true);
  // after submitting, Codeforces sends you to your submissions: watch from there too
  if (/\/(my|status)\b|\/submissions\//.test(location.pathname)) {
    try {
      const mark = JSON.parse(sessionStorage.getItem(JUST_SUBMITTED) || 'null');
      if (mark && Date.now() - mark.at < 3 * 60e3) { send('cfSubmitted', mark); setStatus('waiting for the verdict…'); }
    } catch (err) { /* fine */ }
  }

  // ---------------------------------------------------------- the verdict ----
  const VERDICT = { WRONG_ANSWER: 'Wrong answer', TIME_LIMIT_EXCEEDED: 'Time limit exceeded', MEMORY_LIMIT_EXCEEDED: 'Memory limit exceeded',
                    RUNTIME_ERROR: 'Runtime error', COMPILATION_ERROR: 'Compilation error', IDLENESS_LIMIT_EXCEEDED: 'Idleness limit exceeded' };
  chrome.runtime.onMessage.addListener((m) => {
    if (m?.kind === 'cfWatching') setStatus(m.test ? `testing… (test ${m.test})` : 'waiting for the verdict…');
    if (m?.kind !== 'cfVerdict') return;
    try { sessionStorage.removeItem(JUST_SUBMITTED); } catch (err) { /* fine */ }
    if (m.error) { setStatus(m.error); return; }
    if (m.verdict === 'OK') { setStatus(''); showCard(m); return; }
    const label = VERDICT[m.verdict] || String(m.verdict || '').toLowerCase().replace(/_/g, ' ');
    setStatus(m.verdict === 'COMPILATION_ERROR' ? label : `${label} on test ${m.test}`);
  });

  // ------------------------------------------------------ the rating card ----
  // How hard it felt, like LeetCode's card: 1 easy … 4 hard. It owns 1–4, S
  // and Esc while it's up (capture phase), so they don't go into the editor.
  let card = null, cardData = null, starred = false;
  function showCard(m) {
    cardData = m; starred = false;
    if (!card) {
      card = document.createElement('div');
      card.id = 'lcanki-cf-card';
      card.setAttribute('role', 'group');
      card.setAttribute('aria-label', 'Accepted. How hard was it? Press 1 (easy) to 4 (hard)');
      card.innerHTML = `
        <span class="lcf-ok">Accepted</span>
        <span class="lcf-title"></span>
        <span class="lcf-meta"></span>
        <span class="lcf-keys"><b>1</b> easy <b>2</b> okay <b>3</b> tricky <b>4</b> hard</span>
        <button type="button" class="lcf-star" title="Come back to this (S)" aria-pressed="false">☆</button>
        <button type="button" class="lcf-close" title="Close (Esc)" aria-label="Close">×</button>`;
      document.body.appendChild(card);
      card.querySelector('.lcf-close').addEventListener('click', closeCard);
      card.querySelector('.lcf-star').addEventListener('click', toggleStar);
      card.querySelectorAll('.lcf-keys b').forEach(b => b.addEventListener('click', () => grade(Number(b.textContent))));
    }
    card.querySelector('.lcf-title').textContent = `${m.slug.replace(/^cf-(\d+)-/, '$1')} · ${m.title || ''}`;
    card.querySelector('.lcf-meta').textContent = [m.rating, m.minutes != null ? `${m.minutes} min` : null].filter(Boolean).join(' · ');
    card.querySelector('.lcf-star').textContent = '☆';
    card.hidden = false;
  }
  function closeCard() { if (card) card.hidden = true; cardData = null; }
  function toggleStar() {
    starred = !starred;
    card.querySelector('.lcf-star').textContent = starred ? '★' : '☆';
    card.querySelector('.lcf-star').setAttribute('aria-pressed', String(starred));
    if (cardData) send('cfGrade', { submissionId: cardData.submissionId, slug: cardData.slug, starred });
  }
  function grade(n) {
    if (!cardData) return;
    send('cfGrade', { submissionId: cardData.submissionId, slug: cardData.slug, perceived: n, starred });
    const k = card.querySelector('.lcf-keys');
    k.dataset.picked = String(n);
    setTimeout(() => { delete k.dataset.picked; closeCard(); }, 260);
  }
  window.addEventListener('keydown', (e) => {
    if (!card || card.hidden || !cardData) return;
    const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'Escape' || e.key === 'Esc') { eat(); closeCard(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (e.key === 's' || e.key === 'S') { eat(); if (!e.repeat) toggleStar(); return; }
    if (/^[1-4]$/.test(e.key)) { eat(); if (!e.repeat) grade(Number(e.key)); }
  }, true);

  // only on the problem itself, not Cloudflare's "Just a moment…" page at the same address
  if (prob && document.querySelector('.problem-statement')) startProblem();
})();
