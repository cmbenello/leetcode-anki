# CLAUDE.md — LeetCode Anki

## What This Is

A Chrome extension (Manifest V3) that adds spaced repetition + GitHub-synced progress tracking to LeetCode/NeetCode practice. SM-2 scheduler, active time tracking, auto-commits to a user-specified GitHub repo on every grade.

**Companion to:** `grind/` (CLI focus tool). They don't share code yet, but eventually both can write to the same GitHub tracker repo.

---

## Current Phase: Phase 1 + 2 (MVP)

Phase 1 = SR loop on LeetCode (local only).
Phase 2 = GitHub auto-sync on grade.

These ship together because the GitHub sync is the differentiator vs. just using Anki.

Don't start Phase 3 (multi-site adapters), Phase 4 (categorization, FSRS), or Phase 5 (polish) until 1+2 work end-to-end on real LeetCode.

---

## Repo Structure

```
leetcode-anki/
├── SPEC.md
├── CLAUDE.md
├── CLAUDE_CODE_PROMPT.md
├── README.md                    # install + usage
├── extension/
│   ├── manifest.json            # MV3
│   ├── background.js            # service worker: SPA nav, GitHub sync queue
│   ├── content/
│   │   ├── leetcode.js          # injects on leetcode.com/problems/*
│   │   ├── inject.js            # page-context: reads window.monaco
│   │   └── widget.css
│   ├── popup/
│   │   ├── popup.html           # due-today list + stats
│   │   ├── popup.js
│   │   └── popup.css
│   ├── options/
│   │   ├── options.html         # GitHub PAT, repo, sync toggle
│   │   ├── options.js
│   │   └── options.css
│   ├── newtab/                  # dashboard: goals, growth view, next up, due lists
│   │   ├── growth.js            # radial goal-growth canvas (pure layout + draw)
│   ├── lib/
│   │   ├── sm2.js               # scheduler (+ ease that adapts to lapses), pure
│   │   ├── model.js             # learner model + recommender, ported from Drill, pure
│   │   ├── goals.js             # goal matching/progress + Blind 75, pure
│   │   ├── phases.js            # prep phases: date windows → problems, pure
│   │   ├── dates.js             # LOCAL day keys — single source of truth
│   │   ├── storage.js           # chrome.storage wrapper
│   │   ├── github.js            # Git Data API: blob → tree → commit → ref
│   │   └── time-tracker.js      # active time (visibility + idle)
│   └── icons/                   # 16, 48, 128
└── tests/
    └── sm2.test.js              # node-runnable unit test
```

---

## Architecture Decisions

### Why Manifest V3 + vanilla JS, no build step
- The whole extension is < 1500 LOC. A build pipeline adds friction, not value.
- MV3 is required for new Chrome extensions and supported indefinitely.
- One-line install: `git clone && load unpacked`.

### Why SM-2 (not FSRS)
- ~30 lines, well-documented, "good enough" for personal use.
- FSRS needs a fitted model, which needs review history we don't have on day 1.
- Phase 4 adds FSRS as an option — opt-in once the user has 100+ reviews to fit on.

### Why SPA-aware content script
- LeetCode is a single-page React app. `chrome.scripting` only fires on full loads.
- Background worker listens to `chrome.webNavigation.onHistoryStateUpdated`, sends a `re-init` message to the content script. Content script also runs a `MutationObserver` on `<body>` as a fallback.

### Why a page-context inject script for code extraction
- Content scripts have an isolated world. `window.monaco` lives in the page world.
- We inject `inject.js` via a `<script>` tag (registered in `web_accessible_resources`), it reads `monaco.editor.getModels()[0].getValue()`, and `postMessage`s it back.
- Fallback: read from `localStorage` keys LeetCode uses (`<questionId>_<lang>`).

### Why GitHub Git Data API (not Contents API)
- Contents API = one HTTP call per file, each is its own commit. Ugly history.
- Git Data API = build a tree from blobs, one commit, one ref update. Clean history, atomic.
- Per grade event: ~5 files (solution, meta, notes maybe, log, README, stats). One commit.

### Storage shape
```js
// chrome.storage.local["cards"]
{
  "two-sum": {
    slug: "two-sum",
    title: "Two Sum",
    ease: 2.5,
    interval: 6,            // days
    reps: 3,
    lapses: 0,
    due: 1746000000000,     // ms epoch
    history: [
      { t: 1745000000000, q: 4, durationMs: 320000, lang: "python3" },
      ...
    ]
  },
  ...
}

// chrome.storage.local["settings"]
{
  githubToken: "ghp_...",
  githubRepo: "user/leetcode-tracker",
  syncEnabled: true,
  defaultLang: "python3"
}
```

---

## Working Here

- Read `SPEC.md` and `CLAUDE_CODE_PROMPT.md` at session start.
- Stay in Phase 1+2 until both checklists are done.
- Run `npm test` (scheduler, learner model, goals) before wiring changes to UI.
- Day keys are LOCAL time and come only from `lib/dates.js`; never `toISOString().slice(0, 10)`.
- Never assume card records are well-formed: `getCards()` normalises them (`lib/cards.js`) because one bad record used to break every dashboard request. New-tab sections load independently and show their own errors; don't chain them.
- Submission verdicts come from the judge endpoint via `content/inject.js`; the DOM observer is a fallback only. Runs (`interpret_solution` → `runcode_…/check/`) are posted as their own `kind: 'run'` and only feed attempt factors (`runs`, `failedRuns`, `firstRunMs`, `firstPassRunMs`); a Run must never become a submission. A Run's check says "Accepted" whenever the code ran: wrong output is `correct_answer: false`.
- `lib/model.js` mirrors Drill (`~/Coding/embed/src/embed/engine.py`); keep constants in sync and cite the experiment.
- A logged `pPred` must be the prediction as of the attempt's START (`factors.startedAt`), from earlier attempts only — the attempt's own verdict is stored before the grade and would otherwise leak in. Only `pPredV: 2` entries are trusted; `tests/background.test.js` guards this.
- The rating card's 1–4 is how hard a solve FELT (1 easy … 4 hard), stored as `perceived` on the history entry. It is never a miss: every rated solve counts as solved, and the review timer just follows it. The predictor uses it as Elo partial credit (`PERCEIVED_SCORE` in `lib/model.js`). That weighting is extension-only and uncalibrated; it's in the Drill export so Drill can fit it.
- A peek (Editorial/Solutions opened before Accepted, `attempt.peeked`) shows as a second row on the rating card ("Opened Solutions first, so this counts as help" + *Not true*). P or the button toggles it before rating; a cleared one is stored as `peeked: false, peekCleared: true` with `peekedBy` kept (the user asked for this after a peek they disputed, Nov 2026). The row is hidden otherwise, and P is only taken while it shows.
- While the rating card is up it owns 1–4, S and Esc even when the cursor is in the code editor (focus is usually still there after Submit). It catches them on `window` in the capture phase and calls `preventDefault`, which is what stops Monaco typing the digit; don't add a "skip if typing" check back.
- Topic arcs come from `lib/topics.js`. A problem NeetCode lists goes in NeetCode's roadmap category; anything else goes by its tags, ranked so trees beat graphs (DFS/BFS tags) and linked lists beat two pointers. The graph and the recommender both use it; don't classify topics anywhere else.
- Subtopics come from `lib/subtopics.js`: per topic, ordered tag rules (first match wins, the last entry is the catch-all), picked from catalog tag counts and pinned by `tests/subtopics.test.js` against well-known problems. The opened-topic graph, strength and the recommender all use it.
- Topic strength (`lib/strength.js`) is the model's chance on a typical Medium, replayed with each attempt counting toward its topic/subtopic alone (shared tags like `array` blurred weak topics into their neighbours) and scored by how cleanly it went (`cleanScore`: retries before Accepted, felt difficulty, hints). With every Accepted a full win, Elo just climbs with each solve and strength turns into a count. It's a display metric; the recommender still uses per-tag ability and binary wins. It is NOT drawn on the ring, only in the label hover card and an opened topic's centre. Tried and rejected by the user: a fill along the arc and radial bars (read as quantity), a strong glow, a faint halo (both "ugly"/too loud), dot tinting (invisible at ~2px dots). Don't add another ring visual for it without asking.
- Sister problems (`lib/sisters.js`): a clean solve (cleanScore ≥ 0.65, not peeked) reviews older due/nearly-due problems in the same topic/subtopic or LeetCode similar list at the same or lower difficulty. `settleSisters()` in background.js applies it after grades/dismissals and before `getDueList`; it changes only the schedule fields + `coverage`, NEVER `history` (the model must only learn from attempts on the problem itself). Due now renders by family with one unseen sister each (`sisterFamilies`).
- Codeforces (`lib/codeforces.js`): public API only (problemset.problems, user.status). Problems are keyed `cf-<contest>-<index>`; their rating is the model's prior beta (`priorBeta`), and CF tags map onto LeetCode tag slugs (`CF_TO_LC`, unmapped → `cf:<tag>`). CF attempts join `learnerState()` but NOT the interview-topic strength or sister coverage; they are not cards (no reviews).
- Path view sizing and Today (user's asks, Nov 2026): the graph's height is the window height left above Today, measured: `mountGraph({ fitAbove })` returns the Today list, and `size()` uses its real bottom (distance from the graph's bottom, which doesn't depend on the graph's height) so wrapped titles, short windows and zoom still fit; clamped to 240 px … 60% of the window … 900 px. Width is up to `MAX_W` (1000, about the readable column under it) as long as it's no flatter than 0.3. Only the first `FIT_ROWS` (4) Today rows count (`fitAbove` returns that row's bottom in viewport px, extrapolated when there are fewer), so − / + never resize the graph; a longer list runs below the fold. `update()` never measures while the view is hidden (clientWidth 0): it waits and a ResizeObserver on the stage draws it when shown. Before Nov 12 2026 the first draw on a new tab ran while #icpc-view was still hidden and fell back to 1000 px, and the next redraw (any − / +) measured the real page width and snapped it wider; the user called that a bug, so 1000 is the width they know. renderIcpc calls `icMap.update` after filling Today so the measurement is real; the map's `below` signature is the first FIT_ROWS titles in display order. Don't go back to a fixed tall map or an estimated row height. Both Todays have − / +; changing the count keeps the day's set (`getToday`: fewer drops unfinished items from the end, never solved ones; more appends new picks, learn first) instead of remaking it. Finished items render last (`todoFirst`), and the daily lists show no difficulty, rating or predicted chance. ✕ on an unfinished Today row (`hideProblem`) adds it to `hiddenProblems` ({ slug: { t, title } }), swaps it out with getToday's swap (or drops it when nothing can replace it) and keeps `dailySet.undo` so hide: false puts it back in its slot; `curriculumInputs().hidden` feeds `dailyPool`, `withCoachPicks` and `reviewPick`, and `sisterFamilies` and `getRecommendations` read it too. Options → Hidden problems lists them with Show again (`getHidden`). A Today item is done when it got an Accepted since the set was made (`acceptedSince`: correct attempts, Accepted submissions on cards, and Accepted submissions still waiting unrated in `pendingProblems`). That is deliberately NOT the model's idea of a solve: a peeked Accepted is a miss for the model (`attemptCorrect`) but still done for the day (the user's Spiral Matrix stayed unticked because of that, Nov 2026). The coach likewise gets `solved` = Accepted (`accepted` on the attempt) with `peekedEditorial` beside it: sending the model's `correct` made it tell the user they gave up on a problem they finished. The content script records what set a peek off (`factors.peekedBy`: "clicked Solutions", "editorial page", …) so a wrong peek can be traced; on LeetCode's page only the tab labels match the click rule (the `Solution` token in `class Solution:` resolves to its whole line, which doesn't). The streak is days in a row with at least one Accepted (any problem, from `acceptedEvents`; today joins with its first solve, until then it runs to yesterday), and so is the longest run. It used to be days with the whole set done, read from `dailyLog`, which only updated when a new tab was open that day; the user saw it stuck at 0 (Nov 2026). The calendar is shaded by solves that day (0, 1–2, 3–4, 5+) and has its own hover card (`#ic-cal-tip`, moved to <body>, shown at once; a `title` tooltip was too slow to notice) with the count, that day's set progress and up to 12 names (`history[].solved/titles/n/done`). `dailyLog` entries now keep the set's `slugs` and `made`, so a past day's set progress is re-read from what you solved that day. The Path Today header adds "N solved today".
- Mistakes (`lib/mistakes.js`, pure): MISTAKES is the fixed list of six (four `careless`). A solve can have several: they live on the card's history entry as `h.mistakes` (keys in list order), set by `tagMistake({ mistakes })` on the latest entry if it's under 30 min old (the whole set each time; an empty list clears it); `cardsToAttempts` carries them as `a.mistakes`. Ratings tagged before that have one `h.mistake`: read both only through `mistakesOf()`. Tags are part of the `learnerState` fingerprint (they change no count), and so is the newest rating/submission time (counts alone repeat when a card is deleted and a new problem solved). `accuracy(attempts)` gives week/prev first-try rates (Accepted with `fails === 0`; unknown fails are left out; failed Runs don't count against it) and 30-day mistake counts (each slip counts; `month.tagged` counts solves). It ships to the new tab inside getToday (`accuracy`), to the widget via `getAccuracy` (with `kinds`, so content/leetcode.js keeps no copy of the list), to the coach (`coachInput({ accuracy })`, `trippedUpBy` per attempt) and to both READMEs. The widget's miss card (`#lcanki-miss`) opens as the rating card closes (130 ms) when the attempt had wrong submissions or failed Runs, NOT after the grade's reply: that waits for the GitHub commit and took seconds (the user said it was too slow). 1–6 toggle; every toggle saves the whole set once the grade has been stored (one save in flight, the last state wins). It owns 1–6/Enter/Esc in the capture phase (Enter and Esc both close and keep the picks), and closes itself 20 s after the last key so it never eats typing. While it's up, the rating card's anti-repeat guard eats only true repeats, so a quick second press of the rating key is a pick. There is deliberately no popup on Run: a "samples pass, check your usual slips" reminder was tried and the user had it removed (Nov 2026).
- Codeforces is opt-in (`settings.cfEnabled`, default false; the user dropped ICPC for LeetCode interviews in Nov 2026). Off: `learnerState()` gets `CF_OFF` (no rows, no subs, no grades), so the model, Today, the path and the coach are LeetCode only; `cfSync`, `cfTrack` and `watchCf` return early; the content script on codeforces.com exits; the streak calendar and root README ignore CF. The path uses `unitsFor({ codeforces })`: `LC_UNITS` is UNITS minus `LC_SKIP` (18 units LeetCode has fewer than NEED/TOP_NEED problems for; tests/curriculum.test.js re-derives it from the bundled catalog, so update LC_SKIP when it fails), with `after` rewired through skipped units. `curriculumState(..., { units })` and `validatePlan(..., { units })` take the active list; `curOpts(ls, plan)` builds the options. The daily set and unit picks store `cf` and are remade when it changes. `lcRating` maps LeetCode difficulty tiers onto the CF scale (Easy 800–1200, Medium 1200–1900, Hard 1800–2600, acceptance within the tier); the old mapping topped out near 2090, so upper units were unreachable from LeetCode. The coach prompt is `coachSystem({ codeforces })`: interviews when off, ICPC when on. User-facing names: *Path* (pill, Options section) and *Coach*; internal names (icpcSince, getToday's ICPC graph, icpc-graph.js) are unchanged.
- Codeforces page companion (the user competes in PyPy, not C++, so the template defaults to Python tuned for PyPy: `sys.stdin.buffer.readline`, one `sys.stdout.write` at the end; C++ is the alternative) (`content/codeforces.js` + `.css`, `lib/cf-template.js` via `web_accessible_resources` and dynamic import): the bar only starts when `.problem-statement` exists (Cloudflare's "Just a moment…" page has the same URL and a `clipboard-write=()` permissions policy; copying falls back to `execCommand('copy')`). Sittings are `cfOpened` `{slug: {at, seen}}` in storage; clicking the clock restarts it (rewrites `at`, which the verdict watcher's time uses). A submit is spotted by a capture-phase `submit` listener (problem-page sidebar or submit page) and again from `/my`, `/status` or `/submissions/` within 3 min (sessionStorage mark); `cfSubmitted` → `watchCf()` in background.js polls `user.status` (newest 10, 1.5s then every 3s, up to 50 tries, one watcher per tab) and messages the tab `cfWatching` / `cfVerdict`. On OK it merges the subs into `cfSubs`, stores `cfGrades[submission id] = {slug, t, seconds}` (seconds from `cfOpened.at`), and kicks `cfTrack` + `coachRefresh`. The card's `cfGrade` adds `perceived` (1–4) and `starred`. `cfAttempts(subs, bySlug, grades)` uses them (perceived → `score` like a LeetCode rating; seconds override first-submission-to-OK), and `cfGrades` is part of the `learnerState` fingerprint.
- Codeforces in the tracker repo (`lib/cf-tracker.js`, `cfTrack()` in background.js): `codeforces/README.md` dashboard plus `codeforces/<contest>-<index>/` (README, meta.json, solution.<ext>) for problems solved after a baseline submission id recorded on the first run (`cfTracker` in storage); older history stays dashboard-only so the first run doesn't fetch hundreds of submission pages. Source is scraped from the user's own submission page (`parseSubmissionSource`, `credentials: 'include'`), best effort, ~1.2s apart; failures link to the submission instead. Queued like quant commits, ≤12 problems per commit, triggered when `cfSync` brings new submissions (and by the `cfTrack` message). Never touches `leetcode/` or `quant/`.
- ICPC curriculum + daily set (`lib/curriculum.js`): UNITS (53) is a DAG (each unit's `after` must come earlier; the test checks); a technique Codeforces has no tag for uses `cfAll` (every listed tag present, e.g. bitmask DP = bitmasks + dp). Every unit needs a problem source on some site. Units take problems from both sites (CF tags + rating band, LC tags + `lcRating`). The daily set is made once per local day and stored (`dailySet`), so it never reshuffles on reload; `swap` replaces one item. Its size is `settings.dailyCount`, clamped to 2–`DAILY_MAX` (30) everywhere it's read; − / + resize the stored set in place (adding asks `pickDaily` for the missing count + 2, so the stretch and review slots, which sort last, don't take learn places). Its review slot is a Due-now sister, which is what keeps the backlog shrinking.
- The ICPC view (behind the ICPC pill, in the ring's place) is a graph drawn in the practice ring's visual language (`newtab/icpc-graph.js`), full-bleed like the ring (100vw, up to 1500px) and stretched to an oval so it covers the page (the user wanted it to fill more of the page): hub count, topic arcs labelled outside, units as nodes placed by depth (radii by equal area per unit, but NO rings drawn: the user said they mean nothing), prerequisite links (cross-topic ones fainter, bowed less), and each solved problem as ONE dot in its best-fit unit (band centred nearest its rating), fanning outward and linked to the nearest earlier solve, plus a "web" link from that dot to every other unit it counts toward (the user wants lots of connections between nodes, like the ring; isolated clusters were rejected), with a fixed per-problem jitter (a packed sunflower read as regular "hex dots" and was rejected). Tone by recency, like the ring. Fog: locked units are specks. Only new dots pop in (no long reveal: the user found slow rendering a problem). Names are placed by priority without overlap; the rest show on hover. Tried and dropped: an ICPC ring with problem dots + an unlabelled radial tree (v0.13, "made no sense"), a text-heavy view ("way too much information"), and a hex-tile region map (v0.21: "too regular", slow; the user prefers a graph). Below the graph: today's problems, the streak calendar, one coach line; the skill tree is folded behind "full path". The Today card hides in ICPC mode. The curriculum starts from scratch: only solves on/after `settings.icpcSince` count.
- Speed: `learnerState()` is memoised on a cheap fingerprint of its inputs (card/history/submission counts, meta count, Codeforces subs, catalog versions) because a new tab asks for it from several handlers at once; anything that changes what it depends on must change the fingerprint. The new tab paints Today and the ICPC graph from `localStorage['lcanki.today']` before the worker answers (the user found the view slow to appear). Unit picks (`getUnitPicks`) lead with today's problem for that unit and are fixed per day (`unitPicks`), so clicking a unit is consistent.
- ICPC coach (`lib/coach.js`): Claude re-plans the curriculum from a summary of progress + recent attempts, run through the user's own `claude` CLI, never an API key (the user rejected keys). The extension talks to a native messaging host (`native/coach-host.mjs`, host name `com.leetcode_anki.coach`, registered by `native/install.sh`, whose generated `native/coach-host.sh` wrapper holds machine paths and is git-ignored) over `chrome.runtime.connectNative`; the model is `settings.coachModel` ('opus' default, or 'sonnet' / 'haiku'; the user doesn't want Fable for this); the host runs `claude -p --model … --output-format json --tools "" --no-session-persistence --strict-mcp-config --system-prompt … --json-schema …` in an empty temp dir and returns `structured_output`. Keep tools off: the coach must not be able to touch files. Picks carry NO description (the user found a per-problem reason a spoiler) and the prompt forbids hinting at assigned problems; keep the note to one or two sentences. `validatePlan` must gate everything it returns: only known unit keys, known tags, and shortlist problem ids; clamp numbers; trim text at sentence/word boundaries. The plan feeds `curriculumState(solves, { drills, need, focus })`; drills are extra units with `drill: true`, `after: [parent]`, counting solves only since they were added, never gating other units. Calls are throttled (`COACH_MIN_GAP_MS`, and skipped when no new attempts). Never send handles, emails or tokens in the input. Tests stub the host (`globalThis.__helper` in background.test.js) and run the real host against a fake `claude` (tests/native.test.js).
- Prep phases (`lib/phases.js`) group problems by LOCAL first-solve day. The repo is public: a personal timeline lives only in chrome.storage or the git-ignored `data/phases.local.json`, never in source or tests.
- Anything toggled with the `hidden` attribute relies on the global `[hidden] { display: none !important; }`. Theme rules set `display` and used to out-rank `[hidden]`.
- Manual test loop: load unpacked → visit `leetcode.com/problems/two-sum` → grade → check `chrome.storage.local` in DevTools → check GitHub repo for commit.
- Don't add a build step. If you want TypeScript, write `.js` with JSDoc types.
- Mark `SPEC.md` checklist items with `[x]` when done.
