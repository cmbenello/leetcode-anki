import { getSettings, setSettings, getCards, setCards, getStats, DEFAULT_SETTINGS } from '../lib/storage.js';
import { verifyAccess } from '../lib/github.js';
import { parseDuration, formatDuration, DEFAULT_INTERVALS_MIN, DEFAULT_GROWTH } from '../lib/sm2.js';

const $ = (s) => document.querySelector(s);

function send(kind, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ kind, ...payload }, (resp) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(resp);
    });
  });
}

const F = {
  intAgain: $('#int-again'),
  intHard:  $('#int-hard'),
  intGood:  $('#int-good'),
  intEasy:  $('#int-easy'),
  growHard: $('#grow-hard'),
  growGood: $('#grow-good'),
  growEasy: $('#grow-easy'),
  easeEnabled: $('#ease-enabled'),

  reminderEnabled: $('#reminder-enabled'),
  reminderTime:    $('#reminder-time'),

  repo:        $('#github-repo'),
  token:       $('#github-token'),
  syncEnabled: $('#sync-enabled'),
  defaultLang: $('#default-lang'),
};

function setStatus(el, text, level) {
  el.textContent = text || '';
  el.classList.toggle('ok', level === 'ok');
  el.classList.toggle('err', level === 'err');
}

async function load() {
  const s = await getSettings();
  F.intAgain.value = formatDuration(s.intervals.again);
  F.intHard.value  = formatDuration(s.intervals.hard);
  F.intGood.value  = formatDuration(s.intervals.good);
  F.intEasy.value  = formatDuration(s.intervals.easy);
  F.growHard.value = s.growth.hard;
  F.growGood.value = s.growth.good;
  F.growEasy.value = s.growth.easy;
  F.easeEnabled.checked = s.easeEnabled !== false;

  F.reminderEnabled.checked = !!s.dailyReminderEnabled;
  F.reminderTime.value      = s.dailyReminderTime || '09:00';

  F.repo.value        = s.githubRepo || '';
  F.token.value       = s.githubToken || '';
  F.syncEnabled.checked = !!s.syncEnabled;
  F.defaultLang.value = s.defaultLang || 'python3';
}

function readForm() {
  const intAgain = parseDuration(F.intAgain.value) ?? DEFAULT_INTERVALS_MIN.again;
  const intHard  = parseDuration(F.intHard.value)  ?? DEFAULT_INTERVALS_MIN.hard;
  const intGood  = parseDuration(F.intGood.value)  ?? DEFAULT_INTERVALS_MIN.good;
  const intEasy  = parseDuration(F.intEasy.value)  ?? DEFAULT_INTERVALS_MIN.easy;
  const growHard = parseFloat(F.growHard.value) || DEFAULT_GROWTH.hard;
  const growGood = parseFloat(F.growGood.value) || DEFAULT_GROWTH.good;
  const growEasy = parseFloat(F.growEasy.value) || DEFAULT_GROWTH.easy;
  return {
    intervals: { again: intAgain, hard: intHard, good: intGood, easy: intEasy },
    growth:    { again: 1.0,      hard: growHard, good: growGood, easy: growEasy },
    easeEnabled: F.easeEnabled.checked,
    dailyReminderEnabled: F.reminderEnabled.checked,
    dailyReminderTime:    F.reminderTime.value || '09:00',
    githubRepo:  F.repo.value.trim(),
    githubToken: F.token.value.trim(),
    syncEnabled: F.syncEnabled.checked,
    defaultLang: F.defaultLang.value,
  };
}

$('#save').addEventListener('click', async () => {
  await setSettings(readForm());
  await send('updateDailyReminder');
  setStatus($('#status'), 'saved.', 'ok');
});

$('#reset-intervals').addEventListener('click', () => {
  F.intAgain.value = formatDuration(DEFAULT_INTERVALS_MIN.again);
  F.intHard.value  = formatDuration(DEFAULT_INTERVALS_MIN.hard);
  F.intGood.value  = formatDuration(DEFAULT_INTERVALS_MIN.good);
  F.intEasy.value  = formatDuration(DEFAULT_INTERVALS_MIN.easy);
  F.growHard.value = DEFAULT_GROWTH.hard;
  F.growGood.value = DEFAULT_GROWTH.good;
  F.growEasy.value = DEFAULT_GROWTH.easy;
  setStatus($('#status'), 'reset (click Save to apply).', 'ok');
});

$('#test-reminder').addEventListener('click', async () => {
  await send('fireReminderNow');
});

$('#verify').addEventListener('click', async () => {
  setStatus($('#verify-status'), 'checking…');
  try {
    const info = await verifyAccess({
      token: F.token.value.trim(),
      repo:  F.repo.value.trim(),
    });
    setStatus($('#verify-status'), `ok — ${info.fullName} (default: ${info.defaultBranch})`, 'ok');
  } catch (e) {
    setStatus($('#verify-status'), e.message, 'err');
  }
});

async function runClean(dryRun) {
  const el = $('#clean-status');
  setStatus(el, dryRun ? 'scanning…' : 'repairing…');
  const r = await send('cleanSubmissions', { dryRun });
  if (!r?.ok) { setStatus(el, r?.error || 'failed', 'err'); return; }
  const parts = [
    `${r.removed} bogus verdict${r.removed === 1 ? '' : 's'}`,
    `${r.phantomAccepts} phantom AC${r.phantomAccepts === 1 ? '' : 's'}`,
    `${r.titlesFixed} wrong title${r.titlesFixed === 1 ? '' : 's'}`,
  ];
  setStatus(el, `${dryRun ? 'would fix' : 'fixed'}: ${parts.join(' · ')}`, 'ok');
}
$('#clean-preview').addEventListener('click', () => runClean(true));
$('#clean-run').addEventListener('click', () => runClean(false));

$('#repair-urls').addEventListener('click', async () => {
  if (!confirm('Scan all cards without stored URLs and probe LeetCode to detect their site?')) return;
  const status = $('#repair-status');
  status.textContent = 'scanning…';
  status.className = '';
  const r = await send('repairCardUrls');
  if (r?.ok) {
    status.textContent = `repaired ${r.repaired}/${r.total} (${r.lc} LC · ${r.nc} NC) · skipped ${r.skipped}${r.errors ? ` · ${r.errors} errors` : ''}`;
    status.className = 'ok';
  } else {
    status.textContent = r?.error || 'failed';
    status.className = 'err';
  }
});

$('#export').addEventListener('click', async () => {
  const data = {
    cards: await getCards(),
    stats: await getStats(),
    settings: await getSettings(),
    exportedAt: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leetcode-anki-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

$('#export-drill').addEventListener('click', async () => {
  const r = await send('exportDrill');
  if (!r?.ok) { setStatus($('#drill-status'), r?.error || 'failed', 'err'); return; }
  const n = r.jsonl ? r.jsonl.trim().split('\n').filter(Boolean).length : 0;
  const url = URL.createObjectURL(new Blob([r.jsonl], { type: 'application/x-ndjson' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `leetcode-attempts-${new Date().toISOString().slice(0, 10)}.jsonl`;
  a.click();
  URL.revokeObjectURL(url);
  setStatus($('#drill-status'), `${n} attempts exported`, 'ok');
});

// ---------- LeetCode history import ----------
let importPoll = 0;
function renderImport(st) {
  const el = $('#import-status');
  const running = !!st?.running;
  $('#import-lc').disabled = running;
  $('#import-cancel').hidden = !running;
  if (!st) { setStatus(el, ''); return; }
  if (running) {
    setStatus(el, `importing… ${st.pages} page${st.pages === 1 ? '' : 's'} · ${st.added} submissions · ${st.newCards} new problems`);
  } else if (st.error) {
    setStatus(el, st.error, 'err');
  } else if (st.finishedAt) {
    const when = new Date(st.finishedAt).toLocaleString();
    setStatus(el, `done ${when}: ${st.added} submissions, ${st.newCards} new problems` +
      (st.scheduled ? `, ${st.scheduled} added to reviews at ${st.perDay}/day` : ''), 'ok');
  }
  clearTimeout(importPoll);
  if (running) importPoll = setTimeout(refreshImport, 1000);
}
async function refreshImport() {
  const r = await send('getImportState');
  renderImport(r?.state);
}
$('#import-lc').addEventListener('click', async () => {
  setStatus($('#import-status'), 'starting…');
  const r = await send('startImport', { perDay: +$('#import-per-day').value || 5 });
  if (!r?.ok) setStatus($('#import-status'), r?.error || 'could not start', 'err');
  refreshImport();
});
$('#import-cancel').addEventListener('click', async () => {
  await send('cancelImport');
  refreshImport();
});
refreshImport();

// ---------- NeetCode ----------
(async () => {
  const st = await getSettings();
  $('#open-on').value = st.openOn || 'leetcode';
  $('#open-on').addEventListener('change', async () => {
    await setSettings({ openOn: $('#open-on').value });
    setStatus($('#status'), 'saved.', 'ok');
  });
  const { neetcodeSync } = await chrome.storage.local.get('neetcodeSync');
  $('#nc-status').textContent = neetcodeSync
    ? `Last synced ${new Date(neetcodeSync.at).toLocaleString()}: ${neetcodeSync.count} completed problem${neetcodeSync.count === 1 ? '' : 's'} on NeetCode${neetcodeSync.account ? '' : ' (logged-out progress only, so log in and open a practice list to sync your account)'}.`
    : 'Not synced yet. Open neetcode.io and visit a practice list.';
})();

// ---------- Codeforces ----------
async function refreshCf() {
  const r = await send('getCfState');
  if (!r?.ok) return;
  $('#cf-status').textContent = !r.handle
    ? 'No handle set.'
    : r.error
      ? `Couldn’t sync ${r.handle}: ${r.error}`
      : r.at
        ? `Synced ${new Date(r.at).toLocaleString()}: ${r.submissions} submission${r.submissions === 1 ? '' : 's'}, ${r.solved} problem${r.solved === 1 ? '' : 's'} solved.`
        : 'Not synced yet.';
}
(async () => {
  const st = await getSettings();
  const cfOnBox = $('#cf-on');
  cfOnBox.checked = st.cfEnabled === true;
  $('#cf-fields').disabled = !cfOnBox.checked;
  cfOnBox.addEventListener('change', async () => {
    await setSettings({ cfEnabled: cfOnBox.checked });
    $('#cf-fields').disabled = !cfOnBox.checked;
    setStatus($('#status'), cfOnBox.checked ? 'Codeforces on.' : 'LeetCode only.', 'ok');
    if (cfOnBox.checked && $('#cf-handle').value.trim()) { await send('cfSync'); refreshCf(); }
  });
  $('#cf-handle').value = st.cfHandle || '';
  $('#cf-template').value = st.cfTemplate === 'cpp' ? 'cpp' : 'python';
  $('#cf-template').addEventListener('change', async () => {
    await setSettings({ cfTemplate: $('#cf-template').value });
    setStatus($('#status'), 'saved.', 'ok');
  });
  const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  if (Number.isFinite(st.icpcSince)) $('#icpc-since').value = ymd(st.icpcSince);
  $('#icpc-since').addEventListener('change', async () => {
    const v = $('#icpc-since').value;
    if (!v) return;
    await setSettings({ icpcSince: new Date(`${v}T00:00`).getTime() });   // local midnight
    setStatus($('#status'), 'saved.', 'ok');
  });
  // problems hidden with ✕ on Today, newest first
  const paintHidden = async () => {
    const r = await send('getHidden');
    const ul = $('#hidden-list');
    ul.textContent = '';
    if (!r?.ok || !r.hidden.length) {
      const li = document.createElement('li');
      li.className = 'hint';
      li.textContent = 'None.';
      ul.appendChild(li);
      return;
    }
    for (const h of r.hidden) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = h.title || h.slug;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Show again';
      b.addEventListener('click', async () => { await send('hideProblem', { slug: h.slug, hide: false }); paintHidden(); });
      li.append(name, b);
      ul.appendChild(li);
    }
  };
  paintHidden();
  $('#cf-sync').addEventListener('click', async () => {
    const handle = $('#cf-handle').value.trim();
    await setSettings({ cfHandle: handle });
    $('#cf-status').textContent = handle ? 'Syncing…' : 'No handle set.';
    if (handle) await send('cfSync');
    refreshCf();
  });
  refreshCf();
})();

// ---------- ICPC coach ----------
// The coach runs your claude CLI through a local helper (native/install.sh).
// The install command carries this extension's id, so Chrome lets it talk
// to the helper.
(async () => {
  const st = await getSettings();
  $('#coach-install').textContent = `sh native/install.sh ${chrome.runtime.id}`;
  $('#coach-on').checked = st.coachEnabled !== false;
  $('#coach-model').value = ['opus', 'sonnet', 'haiku'].includes(st.coachModel) ? st.coachModel : 'opus';
  $('#coach-model').addEventListener('change', async () => {
    await setSettings({ coachModel: $('#coach-model').value });
    $('#coach-status').textContent = `The coach will use ${$('#coach-model').selectedOptions[0].textContent.split(' (')[0]}.`;
  });
  const show = (t) => { $('#coach-status').textContent = t; };
  const check = async () => {
    show('Checking…');
    const r = await send('coachPing');
    show(r?.ok ? `Ready: ${r.version}.` : `Not set up yet: ${r?.error || 'no answer'}`);
    return r?.ok;
  };
  $('#coach-on').addEventListener('change', async () => {
    await setSettings({ coachEnabled: $('#coach-on').checked });
    show($('#coach-on').checked ? 'Coach is on.' : 'Coach is off.');
  });
  $('#coach-check').addEventListener('click', check);
  $('#coach-ask').addEventListener('click', async () => {
    if (!(await check())) return;
    show('Asking the coach… (claude can take a minute or two)');
    const r = await send('coachRefresh');
    show(r?.ok ? 'The coach updated your plan. Open a new tab and pick ICPC to see it.' : `The coach couldn’t answer: ${r?.error || 'no response'}`);
  });
  check();
})();

// ---------- prep phases ----------
function phaseRow(p = {}) {
  const row = document.createElement('div');
  row.className = 'phase-row';
  const field = (label, type, value, ph) => {
    const l = document.createElement('label');
    l.textContent = label;
    const i = document.createElement('input');
    i.type = type; i.value = value || ''; if (ph) i.placeholder = ph;
    l.appendChild(i);
    return [l, i];
  };
  const [ln, name] = field('Name', 'text', p.name, 'Interview loop 2027');
  const [lf, from] = field('From', 'date', p.from);
  const [lt, to] = field('To (blank = ongoing)', 'date', p.to);
  name.maxLength = 40;
  const del = document.createElement('button');
  del.type = 'button'; del.textContent = '×'; del.title = 'Remove phase';
  del.addEventListener('click', () => { row.remove(); showPhaseEmpty(); });
  row.append(ln, lf, lt, del);
  row.read = () => ({ id: p.id, name: name.value, from: from.value, to: to.value });
  return row;
}
function showPhaseEmpty() {
  const wrap = $('#phase-rows');
  wrap.querySelector('.phase-empty')?.remove();
  if (!wrap.querySelector('.phase-row')) {
    const e = document.createElement('p');
    e.className = 'phase-empty';
    e.textContent = 'No phases yet: everything counts as Unstructured.';
    wrap.appendChild(e);
  }
}
async function loadPhaseRows() {
  const r = await send('getPhases');
  const wrap = $('#phase-rows');
  wrap.textContent = '';
  if (!r?.ok) { setStatus($('#phase-status'), `couldn’t load phases: ${r?.error || 'no answer'}`, 'err'); return; }
  for (const p of r.phases) wrap.appendChild(phaseRow(p));
  showPhaseEmpty();
}
$('#phase-add').addEventListener('click', () => {
  const row = phaseRow();
  $('#phase-rows').appendChild(row);
  showPhaseEmpty();
  row.querySelector('input').focus();
});
$('#phase-save').addEventListener('click', async () => {
  const list = [...document.querySelectorAll('.phase-row')].map(r => r.read());
  const r = await send('savePhases', { phases: list });
  if (!r?.ok) { setStatus($('#phase-status'), r?.error || 'couldn’t save', 'err'); return; }
  setStatus($('#phase-status'), `saved ${r.phases.length} phase${r.phases.length === 1 ? '' : 's'}.`, 'ok');
  loadPhaseRows();
});
loadPhaseRows();

$('#import').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data.cards) throw new Error('missing "cards" key');
    if (!confirm(`Replace local data with ${Object.keys(data.cards).length} cards?`)) return;
    await setCards(data.cards);
    setStatus($('#status'), 'imported.', 'ok');
  } catch (e) {
    setStatus($('#status'), `import failed: ${e.message}`, 'err');
  }
});

load();
