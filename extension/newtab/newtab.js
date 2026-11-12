import { getCards, getSettings, setSettings } from '../lib/storage.js';
import { dayKey, dayKeyMs, computeStreak } from '../lib/dates.js';
import { mountGrowth } from './growth.js';
import { skillTree, unitStatus, ICPC_TOPICS, DAILY_MAX } from '../lib/curriculum.js';
import { mountGraph } from './icpc-graph.js';

// Where problem links go: LeetCode, or NeetCode's page when one exists.
let openOn = 'leetcode';
getSettings().then(st => { openOn = st.openOn || 'leetcode'; }).catch(() => {});
const ncPage = (nc) => (nc ? `https://neetcode.io/problems/${nc}` : null);
const problemHref = (lcUrl, ncUrl) => (openOn === 'neetcode' && ncUrl ? ncUrl : lcUrl);

const growth = mountGrowth(document.getElementById('growth'), {
  onOpen: (p) => { location.href = problemHref(p.url, ncPage(p.nc)); },
  // a subtopic label was clicked on an opened topic: suggestions there, for the active goal
  onTopic: async (topic, sub = null) => {
    const r = await send('getRecommendations', { id: goalState.activeId, topic, sub, k: 5 });
    return r?.ok ? r.recs.map(x => ({ ...x, href: problemHref(x.url, x.ncUrl) })) : [];
  },
  onOpenSuggestion: (rec) => { location.href = problemHref(rec.url, rec.ncUrl); },
});


const $ = (s) => document.querySelector(s);

// Every call to the background resolves — with { ok: false, error } on
// failure, a thrown sendMessage (tab outlived an extension reload), or no
// answer within 20s. A promise that never settles is how one failed request
// used to freeze the goal view, the count and "Next up" all at once.
function send(kind, payload = {}, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: `no answer to "${kind}" after ${timeoutMs / 1000}s` }), timeoutMs);
    const done = (v) => {
      clearTimeout(timer);
      const out = v ?? { ok: false, error: `empty answer to "${kind}"` };
      if (!out.ok && /unknown kind/i.test(out.error || '')) showStaleBackground();
      resolve(out);
    };
    try {
      chrome.runtime.sendMessage({ kind, ...payload }, (resp) => {
        if (chrome.runtime.lastError) done({ ok: false, error: chrome.runtime.lastError.message });
        else done(resp);
      });
    } catch (e) {
      const msg = e?.message || String(e);
      if (/context invalidated/i.test(msg)) showBanner('The extension was updated — reload this tab.');
      done({ ok: false, error: msg });
    }
  });
}

// Anything unexpected shows up on the page instead of failing silently.
function showBanner(text) {
  if (staleShown) return;                 // the stale-worker banner explains it already
  let el = document.getElementById('page-error');
  if (!el) {
    el = document.createElement('div');
    el.id = 'page-error';
    el.className = 'page-error';
    el.addEventListener('click', () => el.remove());
    document.body.prepend(el);
  }
  el.textContent = `${text}  (click to dismiss)`;
}
// Chrome reads extension PAGES fresh from disk on every new tab, but keeps
// running the background worker it loaded at the last extension reload. After
// the files change, the new page asks the old worker for things it has never
// heard of ("unknown kind: getGoals"). That's proof of a stale worker, and the
// fix is a reload — so offer it right there.
let staleShown = false;
function showStaleBackground() {
  if (staleShown) return;
  staleShown = true;
  document.getElementById('page-error')?.remove();
  const el = document.createElement('div');
  el.id = 'stale-banner';
  el.className = 'page-error stale-banner';
  const text = document.createElement('span');
  text.textContent = 'The extension was updated, but Chrome is still running the old version in the background. Reload it here, or with ↻ on chrome://extensions.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'primary';
  btn.textContent = 'Reload extension';
  btn.addEventListener('click', () => {
    text.textContent = 'Reloading… open a new tab in a moment.';
    btn.remove();
    setTimeout(() => chrome.runtime.reload(), 150);
  });
  el.append(text, btn);
  document.body.prepend(el);
}
window.addEventListener('error', (e) => showBanner(`Something broke: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => showBanner(`Something broke: ${e.reason?.message || e.reason}`));
async function safely(label, fn) {
  try { await fn(); } catch (e) { console.error(`[lcanki] ${label}`, e); showBanner(`${label} failed: ${e?.message || e}`); }
}

// -------------------------------------------------------- daily tracker ----
// One cell per local day, counting DISTINCT problems you touched — graded,
// submitted or imported. Streak and "today" read the same map, so the three
// can never disagree.
function activityByDay(cards, quantCards = [], cfSubs = []) {
  const perDay = {};
  const add = (t, slug) => {
    if (!t) return;
    const k = dayKey(new Date(t));
    (perDay[k] ??= new Set()).add(slug);
  };
  for (const c of Object.values(cards)) {
    for (const h of c.history ?? []) add(h.t, c.slug);
    // NeetCode completions carry no date (t is just when we synced them);
    // counting them would paint a fake burst on the sync day.
    for (const x of c.submissions ?? []) if (!x.undated) add(x.t, c.slug);
  }
  for (const q of quantCards) for (const t of q.reviewTs || []) add(t, `quant:${q.id}`);
  for (const x of cfSubs) add(x.t, x.slug);                    // Codeforces submissions count too
  return Object.fromEntries(Object.entries(perDay).map(([k, set]) => [k, set.size]));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_LABELS = ['Mon', '', 'Wed', '', 'Fri', '', ''];
const heatLevel = (n) => (!n ? 0 : n <= 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4);

function renderHeatmap(byDay) {
  const grid = $('#heatmap'), monthRow = $('#heatmap-months'), dayCol = $('#heatmap-days');
  grid.textContent = ''; monthRow.textContent = '';
  dayCol.innerHTML = DAY_LABELS.map(d => `<span>${d || '&nbsp;'}</span>`).join('');
  const today = new Date(); today.setHours(12, 0, 0, 0);
  // 53 Monday-aligned columns ending with the week that contains today.
  const cur = new Date(today);
  cur.setDate(cur.getDate() - 364);
  cur.setDate(cur.getDate() - ((cur.getDay() + 6) % 7));
  let total = 0, active = 0, prevMonth = -1;
  while (cur <= today) {
    const col = document.createElement('div');
    col.className = 'hm-col';
    const label = document.createElement('span');
    for (let d = 0; d < 7; d++) {
      const key = dayKey(cur);
      const n = byDay[key] || 0;
      const future = cur > today;
      const cell = document.createElement('div');
      cell.className = 'hm-cell' + (future ? ' hm-future' : '');
      cell.dataset.level = String(heatLevel(n));
      cell.title = `${key} — ${n} problem${n === 1 ? '' : 's'}`;
      col.appendChild(cell);
      if (!future) { total += n; if (n) active += 1; }
      if (cur.getDate() <= 7 && cur.getMonth() !== prevMonth && !label.textContent) {
        label.textContent = MONTHS[cur.getMonth()];
        prevMonth = cur.getMonth();
      }
      cur.setDate(cur.getDate() + 1);
    }
    monthRow.appendChild(label);
    grid.appendChild(col);
  }
  $('#heatmap-summary').textContent = `${active} active day${active === 1 ? '' : 's'} in the last year`;
}

// ---------------------------------------------------------------- theme ----
// One look (Glass); the picker is gone. Earlier builds could save another
// theme, so pin it here and in theme-init.js.
document.documentElement.dataset.theme = 'glass';

function makeRow(card) {
  const li = document.createElement('li');
  li.className = 'row';
  const top = document.createElement('div');
  top.className = 'row-top';
  const title = document.createElement('div');
  title.className = 'row-title';
  // Click on the title starts a session beginning with this problem.
  const a = document.createElement('a');
  a.href = card.lastUrl
    || (card.site === 'quant' ? '#'
        : card.site === 'neetcode'
        ? `https://neetcode.io/problems/${card.slug}`
        : `https://leetcode.com/problems/${card.slug}/`);
  a.textContent = card.title || card.slug;
  if (card.site === 'quant') {
    a.target = '_blank';   // open the drill problem in a new tab; LeetCode session/delete don't apply
  } else {
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      await send('startSessionAt', { slug: card.slug });
    });
  }
  title.appendChild(a);
  const when = document.createElement('span');
  when.className = 'row-when';
  if ((card.due ?? 0) <= Date.now()) when.textContent = 'due now';
  else when.textContent = fmtDue(card.due);
  top.appendChild(title);
  top.appendChild(when);
  if (card.site !== 'quant') {
    const del = document.createElement('button');
    del.className = 'row-delete';
    del.title = 'Delete card';
    del.textContent = '×';
    del.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const resp = await send('deleteCard', { slug: card.slug });
      if (resp?.ok) { li.remove(); load(); }
    });
    top.appendChild(del);
  }
  li.appendChild(top);

  const meta = document.createElement('div');
  meta.className = 'row-meta';
  if (card.meta?.difficulty) {
    const d = document.createElement('span');
    d.className = `diff ${card.meta.difficulty}`;
    d.textContent = card.meta.difficulty;
    meta.appendChild(d);
  }
  for (const t of (card.meta?.tags ?? []).slice(0, 3)) {
    const el = document.createElement('span');
    el.className = 'tag';
    el.textContent = t.name;
    meta.appendChild(el);
  }
  if (card.reps) {
    const reps = document.createElement('span');
    reps.style.marginLeft = 'auto';
    reps.textContent = `${card.reps} rep${card.reps === 1 ? '' : 's'}${card.lapses ? ` · ${card.lapses}L` : ''}`;
    meta.appendChild(reps);
  }
  li.appendChild(meta);
  return li;
}

// Due now, by area: the old problems due in each topic/subtopic, and one
// fresh sister to try instead. Solving the sister cleanly reviews them all
// (up to its difficulty), so the list shrinks by an area at a time.
function renderFamilies(families, quantDue) {
  const ul = $('#due-list');
  ul.innerHTML = '';
  for (const f of families) {
    if (f.more) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = `${f.more} more area${f.more === 1 ? '' : 's'}`;
      ul.appendChild(li);
      continue;
    }
    ul.appendChild(familyRow(f));
  }
  for (const c of quantDue.slice(0, 5)) ul.appendChild(makeRow(c));
}

function familyRow(f) {
  const li = document.createElement('li');
  li.className = 'row fam-row';
  const top = document.createElement('div');
  top.className = 'row-top';
  const title = document.createElement('div');
  title.className = 'row-title';
  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'fam-name';
  name.textContent = f.label;
  name.setAttribute('aria-expanded', 'false');
  title.appendChild(name);
  const when = document.createElement('span');
  when.className = 'row-when';
  when.textContent = `${f.cards.length} due`;
  if (f.sister && f.sister.covers != null && f.sister.covers < f.cards.length) when.title = `the suggestion covers ${f.sister.covers} (the harder ones need a harder sister)`;
  top.append(title, when);

  const meta = document.createElement('div');
  meta.className = 'row-meta';
  if (f.sister) {
    const s = f.sister;
    const lead = document.createElement('span');
    lead.className = 'fam-try';
    lead.textContent = 'try';
    const a = document.createElement('a');
    a.className = 'fam-sister';
    a.href = problemHref(s.url, null);
    a.textContent = s.title;
    const n = s.covers ?? f.cards.length;
    a.title = `A fresh problem of the same kind. Solve it cleanly and it reviews ${n === f.cards.length ? (n === 1 ? 'the one' : `all ${n}`) : `${n} of the ${f.cards.length}`} here.`;
    const d = document.createElement('span');
    d.className = `diff ${s.difficulty}`;
    d.textContent = s.difficulty;
    const p = document.createElement('span');
    p.className = 'fam-p';
    p.title = 'Predicted chance you solve it without help';
    p.textContent = `${Math.round(s.p * 100)}%`;
    meta.append(lead, a, d, p);
  } else {
    const none = document.createElement('span');
    none.textContent = 'no unseen problem of this kind left: review one of these';
    meta.appendChild(none);
  }

  const list = document.createElement('ul');
  list.className = 'fam-cards';
  list.hidden = true;
  for (const c of f.cards) {
    const row = document.createElement('li');
    const a = document.createElement('a');
    a.href = c.lastUrl || `https://leetcode.com/problems/${c.slug}/`;
    a.textContent = c.title || c.slug;
    a.addEventListener('click', async (e) => { e.preventDefault(); await send('startSessionAt', { slug: c.slug }); });
    row.appendChild(a);
    if (c.difficulty) {
      const d = document.createElement('span');
      d.className = `diff ${c.difficulty}`;
      d.textContent = c.difficulty;
      row.appendChild(d);
    }
    list.appendChild(row);
  }
  name.addEventListener('click', () => {
    list.hidden = !list.hidden;
    name.setAttribute('aria-expanded', String(!list.hidden));
  });
  li.append(top, meta, list);
  return li;
}

function fmtDue(ms) {
  const min = Math.round((ms - Date.now()) / 60000);
  if (min <= 0) return 'now';
  if (min < 60) return `${min}m`;
  if (min < 1440) return `${Math.round(min / 60)}h`;
  if (min < 43200) return `${Math.round(min / 1440)}d`;
  return `${Math.round(min / 1440 / 30)}mo`;
}

function renderList(sel, items, emptyMsg) {
  const ul = $(sel);
  ul.innerHTML = '';
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = emptyMsg;
    ul.appendChild(li);
    return;
  }
  for (const c of items) ul.appendChild(makeRow(c));
}

async function load() {
  paintCachedToday();                  // the ICPC view and Today, from last time, at once
  applyMode();                         // the ring or the ICPC tree, as you left it
  safely('Goal view', loadGoals);      // independent of everything below
  safely('Dashboard', loadDashboard);
  safely('Today', () => loadToday());
}

// ---------------------------------------------------------------- today ----
// The daily set (lib/curriculum.js): your current ICPC units, a stretch, and
// a review that clears a Due-now area. Made once a day; ✓ when solved.
const SLOT_WORD = { learn: 'learn', stretch: 'stretch', review: 'review' };
try { localStorage.removeItem('lcanki.icpc'); } catch (e) { /* the old ICPC ring's cache */ }
// The last answer is kept in localStorage and drawn the moment a tab opens,
// like the practice ring's: the background is busy with everything else then,
// and the ICPC view shouldn't wait its turn. The fresh answer replaces it
// (the graph only redraws if something changed).
const TODAY_CACHE = 'lcanki.today';
async function loadToday(swap = null) {
  const r = await send('getToday', swap ? { swap } : {});
  if (r?.ok) { try { localStorage.setItem(TODAY_CACHE, JSON.stringify(r)); } catch (e) { /* full or blocked */ } }
  paintToday(r);
}
// ✕: never pick this problem again (it's swapped for another), with a
// moment to undo under whichever Today is showing
let undoTimer = 0;
async function hideToday(it, hide = true) {
  const r = await send('hideProblem', { slug: it.slug, title: it.title, hide });
  if (!r?.ok) return;
  try { localStorage.setItem(TODAY_CACHE, JSON.stringify(r)); } catch (e) { /* full or blocked */ }
  paintToday(r);
  for (const el of document.querySelectorAll('.today-undo')) el.remove();
  clearTimeout(undoTimer);
  if (!hide) return;
  for (const list of [$('#ic-today'), $('#today-list')]) {
    const p = document.createElement('p');
    p.className = 'today-undo';
    p.append(`Hidden for good: ${it.title}. `);
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Undo';
    b.addEventListener('click', () => hideToday(it, false));
    p.appendChild(b);
    list.after(p);
  }
  undoTimer = setTimeout(() => { for (const el of document.querySelectorAll('.today-undo')) el.remove(); }, 12000);
}
function hideButton(it, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.title = 'Never show this problem again';
  b.setAttribute('aria-label', `Never show ${it.title} again`);
  b.textContent = '✕';
  b.addEventListener('click', () => hideToday(it));
  return b;
}
function paintCachedToday() {
  try {
    const c = JSON.parse(localStorage.getItem(TODAY_CACHE) || 'null');
    if (c?.ok) paintToday(c);
  } catch (e) { /* no copy yet */ }
}
function paintToday(r) {
  if (!r?.ok) {
    $('#today-list').innerHTML = '';
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = `Couldn’t pick today’s problems: ${r?.error || 'no response from the extension'}.`;
    $('#today-list').appendChild(li);
    return;
  }
  for (const el of document.querySelectorAll('.today-n')) el.textContent = r.n;
  $('#today-sub').textContent = `${r.done} of ${r.items.length} done${r.streak ? ` · ${r.streak}-day streak` : ''}`;
  const ul = $('#today-list');
  ul.innerHTML = '';
  if (!r.items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Nothing to pick from yet: the problem lists are still loading.';
    ul.appendChild(li);
  }
  for (const it of todoFirst(r.items)) ul.appendChild(todayRow(it));
  lastTree = { units: r.units, current: r.current.map(c => c.key), since: r.since,
               coachNeed: Object.fromEntries((r.coach?.need || []).map(x => [x.unit, x.why])) };
  renderIcpc(r);
  renderCoach(r.coach);
  if (icpcMode && pathOpen) renderSkillTree(lastTree.units, lastTree.current);
}

// --------------------------------------------------------------- ICPC view ----
// What you take in at a glance: units done, your streak, this week's solves;
// the unit(s) you're on and today's problems; the streak calendar. The full
// 53-unit tree is folded away behind "full path".
let pathOpen = false;
try { pathOpen = localStorage.getItem('lcanki.path') === 'open'; } catch (e) { /* storage blocked */ }
// the curriculum as a graph, drawn like the practice ring (newtab/icpc-graph.js):
// drawn only while it's on screen, so new dots pop in where you can see them
const FIT_ROWS = 4;
const icMap = mountGraph($('#icpc-map'), {
  // Today's first FIT_ROWS rows stay on screen under the graph; the rest run
  // below, so − / + never resize it (with fewer rows it leaves room for them)
  fitAbove: () => {
    const rows = $('#ic-today').children;
    if (!rows.length) return null;
    const k = Math.min(FIT_ROWS, rows.length), last = rows[k - 1].getBoundingClientRect();
    return last.height ? last.bottom + (FIT_ROWS - k) * (last.height + 8) : null;
  },
  onUnit: async (unit) => {
    const r = await send('getUnitPicks', { unit, k: 3 });
    return r?.ok ? r.recs.map(x => ({ ...x, href: x.site === 'leetcode' ? problemHref(x.url, null) : x.url })) : [];
  },
  onOpen: (rec) => { location.href = rec.href || (rec.site === 'leetcode' ? problemHref(rec.url, null) : rec.url); },
});
let mapData = null;
// First try: this week's rate, the change from last week, and what tripped
// you up over the last 30 days (careless slips bright, the rest dim).
function renderAccuracy(a) {
  const head = $('#ic-acc'), sub = $('#ic-acc-sub'), list = $('#ic-slips'), note = $('#ic-slips-note');
  if (!head) return;
  list.textContent = '';
  if (!a) { head.textContent = '–'; sub.textContent = ''; note.textContent = ''; return; }
  const pct = (x) => Math.round(x * 100);
  head.textContent = a.week.rate == null ? '–' : `${pct(a.week.rate)}%`;
  const delta = a.week.rate != null && a.prev.rate != null ? pct(a.week.rate) - pct(a.prev.rate) : null;
  sub.textContent = a.week.solves
    ? `${a.week.firstTry} of ${a.week.solves} this week${delta ? ` · ${delta > 0 ? '↑' : '↓'}${Math.abs(delta)}` : ''}`
    : 'no solves this week';
  const top = a.mistakes.slice(0, 5), max = Math.max(1, ...top.map(m => m.n));
  for (const m of top) {
    const li = document.createElement('li');
    li.className = m.careless ? '' : 'deep';
    const name = document.createElement('span'); name.textContent = m.label;
    const bar = document.createElement('span'); bar.className = 'bar'; bar.style.width = `${Math.round((m.n / max) * 100)}%`;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = m.n;
    li.append(name, bar, n);
    list.appendChild(li);
  }
  const untagged = a.month.misses - a.month.tagged;
  note.textContent = !a.month.misses ? 'No misses in the last 30 days.'
    : !a.month.tagged ? `${a.month.misses} solve${a.month.misses === 1 ? '' : 's'} with a miss this month. After an Accepted, press 1–6 for each thing that tripped you up.`
    : untagged > 0 ? `last 30 days · ${untagged} miss${untagged === 1 ? '' : 'es'} not tagged` : 'last 30 days';
}

function renderIcpc(r) {
  const core = r.units.filter(u => !u.drill);
  const byKey = Object.fromEntries(r.units.map(u => [u.key, u]));
  const current = r.current.map(c => c.key);
  mapData = { units: core, current, topics: r.topics, statusOf: (u) => unitStatus(u, byKey, current),
              done: core.filter(u => u.done).length, total: core.length, week: r.weekSolved ?? 0,
              // what's under it changed size: the graph refits (it measures Today itself)
              below: todoFirst(r.items).slice(0, FIT_ROWS).map(x => x.title).join('|') };
  $('#ic-streak').textContent = r.streak || 0;
  renderAccuracy(r.accuracy);
  // today: the day's problems, ticked as you solve them
  const today = $('#ic-today');
  today.textContent = '';
  // the day's set, and everything you've solved today (the set is only part of it)
  const solvedToday = r.history?.at(-1)?.day === r.day ? r.history.at(-1).solved ?? 0 : 0;
  $('#ic-today-sub').textContent = [r.items.length ? `${r.done} of ${r.items.length}` : '',
    solvedToday ? `${solvedToday} solved today` : ''].filter(Boolean).join(' · ');
  // no difficulty: you go in blind, like an interview
  for (const it of todoFirst(r.items)) {
    const li = document.createElement('li');
    li.className = it.done ? 'done' : '';
    const mark = document.createElement('span'); mark.className = 'ic-mark'; mark.textContent = it.done ? '✓' : '○';
    const a = document.createElement('a');
    a.href = it.site === 'leetcode' ? problemHref(it.url, null) : it.url;
    a.textContent = it.title;
    li.append(mark, a);
    if (!it.done) li.appendChild(hideButton(it, 'ic-hide'));
    today.appendChild(li);
  }
  if (icpcMode) icMap.update(mapData);      // after Today is filled: the graph fits itself above it
  // the streak calendar: columns are weeks, rows Monday to Sunday
  const cal = $('#ic-cal');
  cal.textContent = '';
  const first = new Date(`${r.history[0]?.day}T12:00`);
  const pad = (first.getDay() + 6) % 7;                 // Monday-first
  for (let i = 0; i < pad; i++) { const e = document.createElement('i'); e.className = 'c-pad'; cal.appendChild(e); }
  // shaded by problems solved that day; hover one for the count and names
  r.history.forEach((h, i) => {
    const e = document.createElement('i');
    const n = h.solved ?? 0;
    e.className = !n ? 'c-none' : n <= 2 ? 'c-1' : n <= 4 ? 'c-2' : 'c-3';
    if (h.day === r.day) e.classList.add('c-today');
    e.dataset.i = i;
    cal.appendChild(e);
  });
  calHistory = r.history;
  $('#ic-longest').textContent = r.longest ? `longest ${r.longest} day${r.longest === 1 ? '' : 's'}` : '';
}

// The calendar's hover card: shows at once (a title tooltip takes a second
// and was easy to miss). "Wed, Nov 11 · 6 solved", the day's set, the names.
let calHistory = [];
function showCalTip(cell) {
  const tip = $('#ic-cal-tip'), h = calHistory[Number(cell.dataset.i)];
  if (!tip || !h) return;
  tip.textContent = '';
  const head = document.createElement('div');
  const date = document.createElement('b');
  date.textContent = new Date(`${h.day}T12:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  head.append(date, ` · ${h.solved ? `${h.solved} solved` : 'nothing solved'}`);
  tip.appendChild(head);
  if (h.n) {
    const set = document.createElement('div');
    set.className = 'ic-cal-tip-dim';
    set.textContent = `${Math.min(h.done, h.n)} of ${h.n} from the day’s set`;
    tip.appendChild(set);
  }
  if (h.titles?.length) {
    const ul = document.createElement('ul');
    for (const t of h.titles) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
    if (h.solved > h.titles.length) { const li = document.createElement('li'); li.className = 'ic-cal-tip-dim'; li.textContent = `+${h.solved - h.titles.length} more`; ul.appendChild(li); }
    tip.appendChild(ul);
  }
  tip.hidden = false;
  // above the cell, kept inside the window
  const c = cell.getBoundingClientRect(), w = tip.offsetWidth, ht = tip.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, c.left + c.width / 2 - w / 2));
  const top = c.top - ht - 8 >= 8 ? c.top - ht - 8 : c.bottom + 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}
// on <body>: a theme's backdrop-filter on the panels would make "fixed" relative to them
document.body.appendChild($('#ic-cal-tip'));
$('#ic-cal').addEventListener('mouseover', (e) => { const c = e.target.closest('i[data-i]'); if (c) showCalTip(c); });
$('#ic-cal').addEventListener('mouseleave', () => { $('#ic-cal-tip').hidden = true; });

$('#ic-path-toggle').addEventListener('click', () => {
  pathOpen = !pathOpen;
  try { if (pathOpen) localStorage.setItem('lcanki.path', 'open'); else localStorage.removeItem('lcanki.path'); } catch (e) { /* fine */ }
  applyPath();
});
function applyPath() {
  $('#ic-path').hidden = !pathOpen;
  $('#ic-path-toggle').setAttribute('aria-expanded', String(pathOpen));
  $('#ic-path-toggle').textContent = pathOpen ? 'hide the full path' : 'full path ›';
  if (pathOpen && icpcMode && lastTree) renderSkillTree(lastTree.units, lastTree.current);
}

// ---------------------------------------------------------------- coach ----
// Claude's read on how it's going (lib/coach.js), over the tree. Its focus,
// solve targets and drills are already in the tree and its picks in Today.
const fmtAgo = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
// Text with the problem names it mentions turned into links (longest first,
// so "Two Sum II" isn't cut short by "Two Sum").
function linkify(el, text, links = {}) {
  el.textContent = '';
  const names = Object.keys(links).filter(n => n.length >= 4).sort((a, b) => b.length - a.length);
  if (!names.length || !text) { el.textContent = text || ''; return; }
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${names.map(esc).join('|')})`, 'g');
  for (const part of String(text).split(re)) {
    if (!part) continue;
    if (links[part]) {
      const a = document.createElement('a');
      a.href = links[part].includes('leetcode.com') ? problemHref(links[part], null) : links[part];
      a.textContent = part;
      a.className = 'coach-link';
      el.appendChild(a);
    } else el.appendChild(document.createTextNode(part));
  }
}

function renderCoach(c) {
  $('#coach-off').hidden = !!c?.on || c?.enabled === false;
  $('#coach').hidden = !c?.on;
  if (!c?.on) {
    $('#coach-off-text').textContent = c?.helper && !c.helper.ok ? 'The coach isn’t reachable.' : 'Want Claude to coach this?';
    return;
  }
  $('#coach-when').textContent = c.busy ? 'thinking…' : c.error ? 'couldn’t update' : c.at ? fmtAgo(c.at) : '';
  $('#coach-when').title = c.error || '';
  linkify($('#coach-note'), c.note || 'Ask for a plan once you’ve solved a few.', c.links);
}
$('#coach-ask').addEventListener('click', async () => {
  const btn = $('#coach-ask');
  btn.disabled = true;
  $('#coach-when').textContent = 'thinking… (can take a minute)';
  const r = await send('coachRefresh', {}, 180000);
  btn.disabled = false;
  if (!r?.ok && !r?.off) $('#coach-when').textContent = `couldn’t update: ${r?.error || 'no answer'}`;
  loadToday();
});
$('#coach-options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
// a new plan (after a solve, or from another tab): redraw Today and the tree
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.coachPlan && ch.coachPlan.newValue?.at !== ch.coachPlan.oldValue?.at) loadToday();
  });
} catch (e) { /* not in the extension */ }

// ------------------------------------------------------------ ICPC path ----
// The curriculum as a skill tree, left to right: every unit named, linked
// to the unit it builds on (lib/curriculum.js skillTree). Hover one for its
// progress and everything it needs; click it for problems to try there.
const TOPIC_HUE = Object.fromEntries(ICPC_TOPICS.map(t => [t.key, t.hue]));
let treeState = null, lastTree = null;
const fmtSince = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
function renderSkillTree(units, current) {
  const host = $('#skill-tree');
  const byKey = Object.fromEntries(units.map(u => [u.key, u]));
  const shape = skillTree(units);
  const core = units.filter(u => !u.drill);
  const done = core.filter(u => u.done).length;
  $('#tree-sub').textContent = `${done} of ${core.length} units done${lastTree?.since ? ` · counting from ${fmtSince(lastTree.since)}` : ''}`;
  host.textContent = '';
  const inner = document.createElement('div');
  inner.className = 'st-inner';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('st-lines');
  inner.appendChild(svg);
  const ROW = 36, GAP = 34;
  renderOverview(units, current);
  inner.style.height = `${shape.rows * ROW}px`;
  host.appendChild(inner);                  // in the page now, so names can be measured
  const el = {};
  for (const n of shape.nodes) {
    const u = byKey[n.key];
    const status = unitStatus(u, byKey, current);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `st-node st-${status}${u.drill ? ' st-drill' : ''}`;
    b.style.top = `${n.row * ROW}px`;
    b.style.setProperty('--hue', TOPIC_HUE[u.topic] ?? 210);
    const dot = document.createElement('i'); dot.className = 'st-dot';
    const name = document.createElement('span'); name.className = 'st-name'; name.textContent = u.short || u.label;
    b.append(dot, name);
    if (status === 'now' || status === 'open' || status === 'done') b.appendChild(progressBar(u, status));
    if (status === 'now') {
      const need = u.need ?? 5;
      const prog = document.createElement('span'); prog.className = 'st-prog'; prog.textContent = `${Math.min(u.n, need)}/${need}`;
      b.appendChild(prog);
    }
    b.addEventListener('mouseenter', () => treeHover(n.key, true));
    b.addEventListener('mouseleave', () => treeHover(n.key, false));
    b.addEventListener('focus', () => treeHover(n.key, true));
    b.addEventListener('blur', () => treeHover(n.key, false));
    b.addEventListener('click', (e) => { e.stopPropagation(); openUnitPicks(n.key); });
    inner.appendChild(b);
    el[n.key] = b;
  }
  // each column as wide as its widest unit, so a long name and its bar
  // never run into the next column
  const colMax = Array(shape.cols).fill(0);
  for (const n of shape.nodes) colMax[n.col] = Math.max(colMax[n.col], el[n.key].offsetWidth);
  const colX = [];
  colMax.reduce((x, w, c) => { colX[c] = x; return x + w + GAP; }, 0);
  for (const n of shape.nodes) el[n.key].style.left = `${colX[n.col]}px`;
  inner.style.width = `${colX[shape.cols - 1] + colMax[shape.cols - 1] + 8}px`;
  const tip = document.createElement('div');
  tip.className = 'st-tip';
  tip.hidden = true;
  inner.appendChild(tip);
  $('#legend-drill').hidden = !units.some(u => u.drill);
  treeState = { byKey, shape, el, svg, tip, current, ROW, inner };
  drawTreeLines();
}

// a unit's progress: one segment per solve it needs, filled as you go
function progressBar(u, status) {
  const need = u.need ?? 5;
  const bar = document.createElement('span');
  bar.className = 'st-bar';
  const filled = status === 'done' ? need : Math.min(u.n, need);
  for (let i = 0; i < need; i++) {
    const seg = document.createElement('i');
    if (i < filled) seg.className = 'on';
    bar.appendChild(seg);
  }
  return bar;
}

// Every topic at a glance: one square per unit, filled when done, ringed
// when you're on it, faint until it opens. Hover a square for the unit.
function renderOverview(units, current) {
  const host = $('#icpc-overview');
  host.textContent = '';
  const byKey = Object.fromEntries(units.map(u => [u.key, u]));
  for (const t of ICPC_TOPICS) {
    const list = units.filter(u => u.topic === t.key && !u.drill).sort((a, b) => a.band[0] - b.band[0]);
    if (!list.length) continue;
    const g = document.createElement('div');
    g.className = 'ov-topic';
    g.style.setProperty('--hue', t.hue);
    const name = document.createElement('span');
    name.className = 'ov-name';
    const doneN = list.filter(u => u.done).length;
    name.textContent = `${t.label} ${doneN}/${list.length}`;
    const cells = document.createElement('span');
    cells.className = 'ov-cells';
    for (const u of list) {
      const c = document.createElement('i');
      const st = unitStatus(u, byKey, current);
      c.className = `ov-${st}`;
      const need = u.need ?? 5;
      c.title = `${u.label}: ${st === 'done' ? 'done' : st === 'locked' ? 'later' : st === 'next' ? 'opens next' : `${Math.min(u.n, need)} of ${need}`}`;
      cells.appendChild(c);
    }
    g.append(name, cells);
    host.appendChild(g);
  }
}

// elbow lines: out of the parent's name, down the gap between columns, into the child
function drawTreeLines(highlight = new Set()) {
  const { shape, el, svg, ROW, byKey, current } = treeState;
  svg.setAttribute('width', treeState.inner.style.width);
  svg.setAttribute('height', treeState.inner.style.height);
  svg.textContent = '';
  const mid = ROW / 2 - 1;
  for (const n of shape.nodes) {
    if (!n.parent) continue;
    const p = el[n.parent], c = el[n.key];
    const x0 = p.offsetLeft + p.offsetWidth + 4, y0 = p.offsetTop + mid;
    const x2 = c.offsetLeft - 4, y2 = c.offsetTop + mid, xm = x2 - 10;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x0},${y0} H${xm} V${y2} H${x2}`);
    const st = unitStatus(byKey[n.key], byKey, current);
    path.setAttribute('class', `st-line${st === 'next' || st === 'locked' ? ' faint' : ''}${highlight.has(n.key) ? ' on' : ''}`);
    svg.appendChild(path);
  }
}

function treeHover(key, on) {
  if (!treeState) return;
  const { byKey, el, tip, current } = treeState;
  const u = byKey[key];
  // everything it builds on, all the way back, and the lines into them
  const need = new Set();
  const walk = (k) => { for (const a of byKey[k]?.after || []) if (!need.has(a)) { need.add(a); walk(a); } };
  walk(key);
  for (const [k, b] of Object.entries(el)) b.classList.toggle('st-pre', on && need.has(k));
  drawTreeLines(on ? new Set([key, ...need]) : new Set());
  if (!on) { tip.hidden = true; return; }
  const status = unitStatus(u, byKey, current);
  const names = (ks) => ks.map(k => byKey[k]?.short || k).join(' and ');
  const notDone = u.after.filter(k => !byKey[k]?.done);
  tip.textContent = '';
  const head = document.createElement('b'); head.textContent = u.label;
  const line = document.createElement('div');
  const target = u.need ?? 5, topNeed = u.drill ? 0 : Math.min(2, target);
  line.textContent = status === 'done' ? `done · ${u.n} solved cleanly`
    : status === 'now' || status === 'open'
      ? `${status === 'now' ? 'working on it' : 'open'} · ${Math.min(u.n, target)} of ${target} solved${topNeed ? `, ${Math.min(u.top, topNeed)} of ${topNeed} in its harder half` : ''}`
    : `opens once ${names(notDone)} ${notDone.length > 1 ? 'are' : 'is'} done`;
  const band = document.createElement('div');
  band.className = 'st-tip-dim';
  band.textContent = `problems rated ${u.band[0]}–${u.band[1]}${u.after.length ? ` · ${u.drill ? 'a drill off' : 'builds on'} ${names(u.after)}` : ''}`;
  tip.append(head, line, band);
  if (u.why || (target !== 5 && !u.drill)) {
    const why = document.createElement('div');
    why.className = 'st-tip-coach';
    const raised = lastTree?.coachNeed?.[u.key];
    why.textContent = u.drill ? `coach: ${u.why}` : raised ? `coach: ${raised}` : `coach set this to ${target} solves`;
    tip.appendChild(why);
  }
  tip.hidden = false;
  placeUnder(tip, el[key]);
}
// under the unit, or over it near the bottom, so it never scrolls the card
function placeUnder(box, b) {
  const { inner, ROW } = treeState;
  const maxX = inner.offsetWidth - box.offsetWidth - 4;
  box.style.left = `${Math.max(0, Math.min(maxX, b.offsetLeft))}px`;
  const below = b.offsetTop + ROW;
  box.style.top = `${below + box.offsetHeight > inner.offsetHeight ? Math.max(0, b.offsetTop - box.offsetHeight - 4) : below}px`;
}

// a unit's suggestions, in a small card under it
let picksFor = null;
async function openUnitPicks(key) {
  closeUnitPicks();
  if (!treeState) return;
  const b = treeState.el[key];
  const box = document.createElement('div');
  box.className = 'st-picks';
  const head = document.createElement('div');
  head.className = 'st-tip-dim';
  head.textContent = `${treeState.byKey[key].short} · try`;
  box.appendChild(head);
  const list = document.createElement('div');
  list.textContent = 'finding some…';
  box.appendChild(list);
  treeState.inner.appendChild(box);
  treeState.tip.hidden = true;
  placeUnder(box, b);
  picksFor = { key, box };
  const r = await send('getUnitPicks', { unit: key, k: 3 });
  if (picksFor?.key !== key) return;
  list.textContent = '';
  const recs = r?.ok ? r.recs : [];
  if (!recs.length) list.textContent = 'nothing new to try here';
  for (const x of recs) {
    const row = document.createElement('div');
    row.className = 'st-pick';
    const a = document.createElement('a');
    a.href = x.site === 'leetcode' ? problemHref(x.url, null) : x.url;
    a.textContent = x.title;
    const meta = document.createElement('span');
    meta.className = 'st-tip-dim';
    meta.textContent = ` ${x.difficulty} · ${Math.round(x.p * 100)}%`;
    row.append(a, meta);
    list.appendChild(row);
  }
  placeUnder(box, b);
}
function closeUnitPicks() {
  picksFor?.box.remove();
  picksFor = null;
}
document.addEventListener('click', (e) => { if (picksFor && !picksFor.box.contains(e.target)) closeUnitPicks(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeUnitPicks(); });

function todayRow(it) {
  const li = document.createElement('li');
  li.className = `row today-row${it.done ? ' done' : ''}`;
  const top = document.createElement('div');
  top.className = 'row-top';
  const mark = document.createElement('span');
  mark.className = 'today-mark';
  mark.textContent = it.done ? '✓' : '○';
  const slot = document.createElement('span');
  slot.className = `today-slot ${it.slot}`;
  slot.textContent = SLOT_WORD[it.slot] || it.slot;
  const title = document.createElement('div');
  title.className = 'row-title';
  const a = document.createElement('a');
  a.href = it.site === 'leetcode' ? problemHref(it.url, null) : it.url;
  a.textContent = it.title;
  title.appendChild(a);
  // no predicted chance here: like the difficulty, it says how hard it is
  const swap = document.createElement('button');
  swap.type = 'button';
  swap.className = 'today-swap';
  swap.title = 'Swap for another';
  swap.setAttribute('aria-label', 'Swap for another problem');
  swap.textContent = '↻';
  swap.addEventListener('click', () => loadToday(it.slug));
  top.append(mark, slot, title, swap);
  if (!it.done) top.appendChild(hideButton(it, 'today-swap today-hide'));

  const meta = document.createElement('div');
  meta.className = 'row-meta';
  const site = document.createElement('span');
  site.className = 'today-site';
  site.textContent = it.site === 'codeforces' ? 'Codeforces' : 'LeetCode';
  meta.appendChild(site);
  // no difficulty or rating: you go in blind, like an interview
  const why = document.createElement('span');
  why.className = 'today-why';
  why.textContent = it.coach ? `coach’s pick${it.unitLabel ? ` · ${it.unitLabel}` : ''}`
    : it.slot === 'review'
      ? (it.area ? `reviews ${it.covers ?? ''} in ${it.area}`.replace('  ', ' ') : `keeps ${it.unitLabel || 'an old unit'} fresh`)
      : (it.unitLabel || '');
  meta.appendChild(why);
  li.append(top, meta);
  return li;
}

async function setDailyCount(delta) {
  const st = await getSettings();
  const n = Math.max(2, Math.min(DAILY_MAX, (Number(st.dailyCount) || 4) + delta));
  if (n === (Number(st.dailyCount) || 4)) return;
  await setSettings({ dailyCount: n });
  loadToday();
}
// − / + on both Todays (the card and the Path view)
for (const b of document.querySelectorAll('.today-less')) b.addEventListener('click', () => setDailyCount(-1));
for (const b of document.querySelectorAll('.today-more')) b.addEventListener('click', () => setDailyCount(1));
// what's left to do first; what you've finished drops to the bottom
function todoFirst(items) { return [...items.filter(x => !x.done), ...items.filter(x => x.done)]; }

async function loadDashboard() {
  const r = await send('getDueList');
  if (!r?.ok) return;

  // Quant drills are synced via the bridge into a separate store; pull them in
  // so they show alongside LeetCode cards in the counts and the Due-now list.
  let quantRows = [];
  let qrCards = [];
  try {
    const qr = await send('quant-cards');
    if (qr?.ok) {
      qrCards = qr.cards || [];
      const nowMs = Date.now();
      quantRows = (qr.cards || []).map(qc => ({
        slug: qc.id, site: 'quant', title: qc.title || qc.id,
        due: qc.due ?? nowMs, reps: qc.reps || 0, lapses: qc.lapses || 0,
        lastUrl: qc.url || null,
        meta: {
          difficulty: (qc.difficulty && qc.difficulty !== '—') ? qc.difficulty : null,
          tags: ['Quant'].concat(qc.tags || []).slice(0, 3).map(t => ({ name: t })),
        },
      }));
    }
  } catch (e) {}
  const quantDue = quantRows.filter(c => (c.due ?? 0) <= Date.now()).sort((a, b) => (a.due ?? 0) - (b.due ?? 0));

  $('#stat-due').textContent = r.due.length + quantDue.length;
  $('#stat-tracked').textContent = r.total + quantRows.length;
  let cfSubs = [];
  try { if ((await getSettings()).cfEnabled === true) cfSubs = (await chrome.storage.local.get('cfSubs')).cfSubs?.subs || []; } catch (e) { /* none */ }
  const activity = activityByDay(await getCards(), qrCards, cfSubs);
  const todayCount = activity[dayKey(new Date())] ?? 0;
  const streak = computeStreak(activity);
  $('#stat-today').textContent = todayCount;
  $('#stat-streak').textContent = streak;

  // Aggregate over BOTH the per-card submissions array (new) and per-grade
  // history submissions (older cards). A card counts as solved if it has any
  // Accepted submission anywhere OR has been graded with reps > 0.
  const cards = await getCards();
  let ac = 0, total = 0, solved = 0;
  for (const c of Object.values(cards)) {
    const subs = [
      ...(c.submissions ?? []),
      ...(c.history ?? []).map(h => h.submission).filter(Boolean),
    ];
    let acdHere = false;
    for (const s of subs) {
      total += 1;
      if (/accepted/i.test(s?.status || '')) { ac += 1; acdHere = true; }
    }
    if (acdHere || (c.reps ?? 0) > 0) solved += 1;
  }
  $('#stat-ac').textContent = total ? `${Math.round((ac / total) * 100)}%` : '—';
  const solvedAll = solved + quantRows.length;                  // quant cards are solved-by-definition
  $('#hero-solved').textContent = solvedAll;


  await safely('Recent activity', () => renderRecent(cards));
  await safely('Daily activity', () => renderHeatmap(activity));

  const allDue = [...r.due, ...quantDue].sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  const fams = (r.families || []).filter(f => !f.more);
  const areas = fams.length + ((r.families || []).find(f => f.more)?.more || 0);
  $('#due-summary').textContent = allDue.length
    ? `${allDue.length} problem${allDue.length === 1 ? '' : 's'}${fams.length ? ` in ${areas} area${areas === 1 ? '' : 's'}` : ' ready'}`
    : '';
  if (fams.length) renderFamilies(r.families, quantDue);
  else renderList('#due-list', allDue.slice(0, 15), 'Nothing due — pick a new problem.');
  const quantUpcoming = quantRows.filter(c => (c.due ?? 0) > Date.now());
  const allUpcoming = [...(r.upcoming || []), ...quantUpcoming].sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  renderList('#upcoming-list', allUpcoming.slice(0, 10), '—');
}

// ---------------------------------------------------------------- goals ----
let goalState = { goals: [], activeId: null, presets: { interviewTags: [] } };
let editingId = null;
let formType = 'tags';

const humanTag = (t) => ({
  'hash-table': 'hashing', 'dynamic-programming': 'DP', 'heap-priority-queue': 'heap',
  'breadth-first-search': 'BFS', 'depth-first-search': 'DFS',
}[t] || t.replace(/-/g, ' '));

// The graph must be there the moment a tab opens. Waking the background
// worker and reading storage takes 100ms+ (more with a big history), so the
// last answer is kept in localStorage and drawn straight away; the fresh one
// replaces it only if something actually changed.
const HOME_CACHE = 'lcanki.home';
const viewKey = (v) => JSON.stringify({ ...v, now: 0 });     // the clock alone isn't a change
let shownKey = null;
function writeHomeCache(home) {
  try { localStorage.setItem(HOME_CACHE, JSON.stringify(home)); } catch (e) { /* full or blocked: just slower next time */ }
}
// The ICPC pill flips the big view from your practice ring to the ICPC
// curriculum's skill tree, in the same place; All practice (or a goal) flips
// back. Which one you were on is remembered per browser.
let icpcMode = false;
try { icpcMode = localStorage.getItem('lcanki.mode') === 'icpc'; } catch (e) { /* storage blocked */ }
let ringView = null;                         // the last view the ring was given
function showRing(view) {
  ringView = view;
  if (icpcMode) return;                      // drawn when you flip back
  growth.update(view);
}
function setMode(icpc) {
  if (icpc === icpcMode) return;
  icpcMode = icpc;
  try { if (icpc) localStorage.setItem('lcanki.mode', 'icpc'); else localStorage.removeItem('lcanki.mode'); } catch (e) { /* fine */ }
  applyMode(true);
}
function applyMode(animate = false) {
  const ring = $('#growth'), tree = $('#icpc-view');
  ring.hidden = icpcMode;
  tree.hidden = !icpcMode;
  const shown = icpcMode ? tree : ring;
  if (animate) { shown.classList.remove('flip-in'); void shown.offsetWidth; shown.classList.add('flip-in'); }
  $('.today-card').hidden = icpcMode;          // the ICPC view shows today's problems itself
  if (icpcMode && mapData) icMap.update(mapData);
  applyPath();
  if (!icpcMode && ringView) growth.update(ringView);   // it was sized while hidden
  renderPills();
}
function paintHome(c) {
  goalState = c.goals;
  renderPills();
  c.view.now = Date.now();                  // "recent" / "today" relative to now
  showRing(c.view);
  shownKey = viewKey(c.view);
}
// 1. This page's last copy, synchronously, so the graph is in the very first
//    frame. Nothing here waits: every millisecond before the first frame is
//    a millisecond of Chrome's own blank tab showing.
try {
  const c = JSON.parse(localStorage.getItem(HOME_CACHE) || 'null');
  if (c?.goals?.ok && c?.view?.ok) paintHome(c);
} catch (e) { /* no copy yet: the graph fills in when the worker answers */ }
document.documentElement.classList.add('lcanki-ready');
// 2. The background's copy, kept current on every change: replaces it only
//    if something changed since this page last ran (e.g. a solve).
window.__lcankiHome?.then((c) => {
  if (!c?.goals?.ok || !c?.view?.ok || viewKey(c.view) === shownKey) return;
  paintHome(c);
  writeHomeCache({ goals: c.goals, view: c.view });
});

// Refreshes can overlap (a pill click and a tab-focus reload); only the
// newest one may draw.
let goalsSeq = 0;
async function loadGoals() {
  const my = ++goalsSeq;
  let home = await send('getHome');
  if (my !== goalsSeq) return;
  if (!home?.ok && /unknown kind/i.test(home?.error || '')) {
    // a worker from before getHome existed: the old two requests
    const r = await send('getGoals');
    const view = r?.ok ? await send('getGoalView', { id: r.activeId }) : null;
    home = { ok: !!view?.ok, goals: r, view, error: view?.error || r?.error };
    if (my !== goalsSeq) return;
  }
  if (home?.goals?.ok) { goalState = home.goals; renderPills(); }
  else showBanner(`Couldn’t load goals: ${home?.goals?.error || home?.error}`);
  loadNext(my);
  if (home?.view?.ok) {
    const key = viewKey(home.view);
    if (key !== shownKey) { showRing(home.view); shownKey = key; }
    writeHomeCache({ goals: home.goals, view: home.view });
  } else if (shownKey == null) {
    growth.fail(home?.view?.error || home?.error || 'no answer from the extension');
  } else {
    showBanner(`Couldn’t refresh the graph: ${home?.view?.error || home?.error || 'no answer'}`);
  }
}

function renderPills() {
  const wrap = $('#goal-pills');
  wrap.textContent = '';
  const simple = (label, on, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill' + (on ? ' on' : '');
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', onClick);
    wrap.appendChild(b);
  };
  simple('All practice', !icpcMode && !goalState.activeId, 'Everything you’ve solved', async () => {
    if (goalState.activeId) { await send('setActiveGoal', { id: null }); setMode(false); loadGoals(); }
    else setMode(false);
  });
  for (const g of goalState.goals) {
    const b = document.createElement('button');
    b.type = 'button';
    const active = !icpcMode && g.id === goalState.activeId;
    b.className = 'pill' + (active ? ' on' : '');
    const name = document.createElement('span'); name.textContent = g.name;
    const cnt = document.createElement('span'); cnt.className = 'pill-count';
    cnt.textContent = `${g.progress.done}/${g.progress.target}`;
    b.append(name, cnt);
    b.title = active ? 'Click to edit' : 'Show this goal';
    b.addEventListener('click', async () => {
      if (active) { openForm(g); return; }
      setMode(false);
      await send('setActiveGoal', { id: g.id });
      loadGoals();
    });
    wrap.appendChild(b);
  }
  simple('Path', icpcMode, 'Your path: the techniques you’ve done, what you’re on, what opens next', () => setMode(true));
  // No "+ set a goal" pill: the graph shows all your practice. Goals made
  // earlier still show here and can be edited or deleted from their pill.
}

function setFormType(t) {
  formType = t;
  for (const b of document.querySelectorAll('#goal-type button')) b.classList.toggle('on', b.dataset.type === t);
  for (const row of document.querySelectorAll('#goal-form [data-for]')) {
    row.hidden = !row.dataset.for.split(' ').includes(t);
  }
}

function openForm(goal) {
  editingId = goal?.id ?? null;
  const f = $('#goal-form');
  f.hidden = false;
  $('#goal-error').textContent = '';
  $('#goal-name').value = goal?.name ?? '';
  $('#goal-target').value = goal?.type === 'list' ? 100 : (goal?.target ?? 100);
  $('#goal-deadline').value = goal?.deadline ?? '';
  $('#goal-slugs').value = goal?.type === 'list' ? (goal.slugs || []).join('\n') : '';
  const chosen = new Set(goal?.type === 'tags' ? goal.tags : goalState.presets.interviewTags);
  const chips = $('#goal-tags');
  chips.textContent = '';
  for (const t of goalState.presets.interviewTags) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chip' + (chosen.has(t) ? ' on' : '');
    c.dataset.tag = t;
    c.textContent = humanTag(t);
    c.addEventListener('click', () => c.classList.toggle('on'));
    chips.appendChild(c);
  }
  setFormType(goal ? goal.type : 'tags');
  $('#goal-delete').hidden = !goal;
  $('#goal-name').focus();
}

for (const b of document.querySelectorAll('#goal-type button')) {
  b.addEventListener('click', () => {
    setFormType(b.dataset.type);
    const presetName = { blind75: 'Blind 75', nc150: 'NeetCode 150', nc250: 'NeetCode 250' }[b.dataset.type];
    if (presetName && (!$('#goal-name').value || Object.values({ a: 'Blind 75', b: 'NeetCode 150', c: 'NeetCode 250' }).includes($('#goal-name').value))) {
      $('#goal-name').value = presetName;
    }
  });
}
$('#goal-cancel').addEventListener('click', () => { $('#goal-form').hidden = true; });
$('#goal-delete').addEventListener('click', async () => {
  if (!editingId || !confirm('Delete this goal? Your solved problems are not affected.')) return;
  await send('deleteGoal', { id: editingId });
  $('#goal-form').hidden = true;
  loadGoals();
});
$('#goal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const goal = {
    id: editingId || undefined,
    name: $('#goal-name').value.trim() || 'My goal',
    deadline: $('#goal-deadline').value || null,
    target: +$('#goal-target').value || 100,
  };
  if (formType === 'blind75' || formType === 'nc150' || formType === 'nc250') goal.preset = formType;
  else if (formType === 'list') { goal.type = 'list'; goal.slugsText = $('#goal-slugs').value; }
  else if (formType === 'tags') {
    goal.type = 'tags';
    goal.tags = [...document.querySelectorAll('#goal-tags .chip.on')].map(c => c.dataset.tag);
  } else goal.type = 'all';
  const r = await send('saveGoal', { goal });
  if (!r?.ok) { $('#goal-error').textContent = r?.error || 'could not save'; return; }
  $('#goal-form').hidden = true;
  if (!editingId) await send('setActiveGoal', { id: r.goal.id });
  loadGoals();
});

// ------------------------------------------------------- history import ----
// Until you've imported once, offer it right under the goals: the growth view
// only knows the problems this extension has seen, not your whole history.
let importTimer = 0;
async function refreshImportCta() {
  const r = await send('getImportState');
  const st = r?.ok ? r.state : null;
  const cta = $('#import-cta'), btn = $('#import-btn'), msg = $('#import-msg');
  if (st?.completedOnce && !st.running) { cta.hidden = true; return; }
  cta.hidden = false;
  clearTimeout(importTimer);
  if (st?.running) {
    btn.disabled = true;
    btn.textContent = 'Importing your LeetCode history…';
    msg.textContent = `${st.added} submissions · ${st.newCards} new problems`;
    importTimer = setTimeout(async () => {
      await refreshImportCta();
      const again = await send('getImportState');
      if (again?.state && !again.state.running) { loadGoals(); loadDashboard(); }
    }, 1500);
  } else {
    btn.disabled = false;
    btn.textContent = '↓ Grow it from your LeetCode history';
    msg.textContent = st?.error ? st.error : '';
  }
}
$('#import-btn').addEventListener('click', async () => {
  $('#import-msg').textContent = 'opening LeetCode in the background…';
  const r = await send('startImport', { perDay: 5 }, 45000);
  if (!r?.ok) $('#import-msg').textContent = r?.error || 'could not start';
  refreshImportCta();
});
refreshImportCta();

// -------------------------------------------------------------- next up ----
let nextRetry = 0;
async function loadNext(my = goalsSeq) {
  const r = await send('getRecommendations', { id: goalState.activeId, k: 5 });
  if (my !== goalsSeq) return;
  if (!r?.ok) {
    // Never leave "Ranking…" up forever: say what went wrong and offer a retry.
    const ul = $('#next-list');
    ul.textContent = '';
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = `Couldn’t rank problems: ${r?.error || 'no response from the extension'}. `;
    const retry = document.createElement('a');
    retry.href = '#';
    retry.textContent = 'Try again';
    retry.addEventListener('click', (e) => { e.preventDefault(); loadNext(); });
    li.appendChild(retry);
    ul.appendChild(li);
    return;
  }
  const active = goalState.goals.find(g => g.id === goalState.activeId);
  $('#next-sub').textContent = active ? `for ${active.name}` : 'picked for you';
  const ul = $('#next-list');
  ul.textContent = '';
  if (!r.recs.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = !r.catalog.size
      ? 'Loading LeetCode’s problem list…'
      : 'Nothing new to suggest right now — your due reviews come first.';
    ul.appendChild(li);
  }
  for (const rec of r.recs) ul.appendChild(nextRow(rec));

  const foot = [];
  const c = r.calibration;
  if (c?.n >= 5) {
    foot.push(`So far the model said ${Math.round(c.predicted * 100)}% and you solved ${Math.round(c.actual * 100)}% (${c.n} attempts).`);
  } else {
    foot.push('Predictions start personalising after a few graded attempts.');
  }
  if (r.weakest?.length) foot.push(`Weakest: ${r.weakest.map(w => humanTag(w.concept)).join(', ')}.`);
  if (r.catalog.refreshing && r.catalog.total) {
    foot.push(`Updating LeetCode’s problem list (${r.catalog.done.toLocaleString()} / ${r.catalog.total.toLocaleString()})…`);
  }
  $('#next-foot').textContent = foot.join(' ');

  clearTimeout(nextRetry);
  if (r.catalog.refreshing || !r.catalog.size) nextRetry = setTimeout(() => loadNext(), 3000);
}

function nextRow(rec) {
  const li = document.createElement('li');
  li.className = 'row next-row';
  const top = document.createElement('div');
  top.className = 'row-top';
  const title = document.createElement('div');
  title.className = 'row-title';
  const a = document.createElement('a');
  a.href = problemHref(rec.url, rec.ncUrl);
  a.textContent = rec.title;
  title.appendChild(a);
  const p = document.createElement('span');
  p.className = 'pred';
  p.title = 'Predicted chance you solve it without help';
  const bar = document.createElement('span'); bar.className = 'pmeter';
  const fill = document.createElement('i'); fill.style.width = `${Math.round(rec.p * 100)}%`;
  bar.appendChild(fill);
  p.append(bar, `${Math.round(rec.p * 100)}%`);
  top.append(title, p);

  const meta = document.createElement('div');
  meta.className = 'row-meta';
  if (rec.difficulty) {
    const d = document.createElement('span');
    d.className = `diff ${rec.difficulty}`;
    d.textContent = rec.difficulty;
    meta.appendChild(d);
  }
  for (const t of rec.tags.slice(0, 2)) {
    const el = document.createElement('span'); el.className = 'tag'; el.textContent = humanTag(t);
    meta.appendChild(el);
  }
  const other = openOn === 'neetcode' ? { href: rec.url, text: 'LeetCode' } : rec.ncUrl ? { href: rec.ncUrl, text: 'NeetCode' } : null;
  if (other) {
    const l = document.createElement('a');
    l.className = 'alt-link';
    l.href = other.href;
    l.textContent = `${other.text} ↗`;
    meta.appendChild(l);
  }
  const why = document.createElement('div');
  why.className = 'why';
  why.textContent = rec.reason;
  if (rec.evidence?.length) {
    const ev = document.createElement('span');
    ev.className = 'evidence';
    ev.textContent = ` · like ${rec.evidence.map(e => `${e.title} ${e.correct ? '✓' : '✗'}`).join(', ')}`;
    why.appendChild(ev);
  }
  li.append(top, meta, why);
  return li;
}


function buttonLabel(q) {
  return q === 0 ? 'Again' : q === 3 ? 'Hard' : q === 5 ? 'Easy' : 'Good';
}
function fmtRelative(t) {
  const d = Date.now() - t;
  if (d < 60_000)         return 'just now';
  if (d < 3_600_000)      return `${Math.round(d / 60_000)}m ago`;
  if (d < 86_400_000)     return `${Math.round(d / 3_600_000)}h ago`;
  if (d < 7 * 86_400_000) return `${Math.round(d / 86_400_000)}d ago`;
  return dayKeyMs(t);
}

function renderRecent(cards) {
  const events = [];
  for (const c of Object.values(cards)) {
    const base = {
      slug: c.slug,
      site: c.site || 'leetcode',
      title: c.title || c.slug,
      url: c.lastUrl,
    };
    // Grade events
    for (const h of (c.history ?? [])) {
      events.push({
        ...base,
        t: h.t,
        kind: 'grade',
        grade: buttonLabel(h.q),
        status: h.submission?.status,
      });
    }
    // Submission events (every detected outcome, AC or otherwise). These
    // surface immediately on AC even before the user grades.
    for (const s of (c.submissions ?? [])) {
      if (s.undated) continue;               // synced from NeetCode: no real date
      events.push({
        ...base,
        t: s.t,
        kind: 'submission',
        status: s.status,
      });
    }
  }
  events.sort((a, b) => b.t - a.t);
  const top = events.slice(0, 25);

  const ul = $('#recent-list');
  ul.innerHTML = '';
  if (!top.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No activity yet.';
    ul.appendChild(li);
    return;
  }
  for (const r of top) {
    const li = document.createElement('li');
    li.className = 'row';

    const top2 = document.createElement('div');
    top2.className = 'row-top';
    const title = document.createElement('div');
    title.className = 'row-title';
    const a = document.createElement('a');
    a.href = r.url
      || (r.site === 'neetcode'
          ? `https://neetcode.io/problems/${r.slug}`
          : `https://leetcode.com/problems/${r.slug}/`);
    a.textContent = r.title;
    title.appendChild(a);
    const when = document.createElement('span');
    when.className = 'row-when';
    when.textContent = fmtRelative(r.t);
    top2.appendChild(title);
    top2.appendChild(when);
    li.appendChild(top2);

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    if (r.kind === 'grade') {
      const grade = document.createElement('span');
      grade.className = `h-grade ${r.grade.toLowerCase()}`;
      grade.textContent = `graded ${r.grade}`;
      meta.appendChild(grade);
      if (r.status) {
        const status = document.createElement('span');
        status.className = 'tag';
        status.textContent = r.status;
        meta.appendChild(status);
      }
    } else {
      const status = document.createElement('span');
      const ok = /accepted/i.test(r.status || '');
      status.className = `h-grade ${ok ? 'good' : 'again'}`;
      status.textContent = r.status || 'submitted';
      meta.appendChild(status);
    }
    li.appendChild(meta);
    ul.appendChild(li);
  }
}

// Refresh only when the user actually returns to the dashboard tab. No
// listener on chrome.storage — that was thrashing the page mid-view.
let lastReloadAt = Date.now();
function maybeReload() {
  // 2-second floor so rapid focus/blur cycles don't refire.
  const now = Date.now();
  if (now - lastReloadAt < 2000) return;
  lastReloadAt = now;
  load();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') maybeReload();
});
window.addEventListener('focus', maybeReload);


$('#open-options').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

load();
