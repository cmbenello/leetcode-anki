# LeetCode Anki

Chrome extension that adds Anki-style spaced repetition to LeetCode and auto-commits your progress to a GitHub repo.

- After an Accepted, a small corner bar asks *how hard was it?* Rate 1 (easy) to 4 (very hard), by click or key. Spaced repetition does the rest and adapts to lapses
- Verdicts read from LeetCode's own judge response, so Run results, stale history and quick problem switches can't be misrecorded. Runs are tracked separately (how many, how many came back wrong, time to a first draft and to passing the samples) and show in each problem's history
- Goals ("Google interview", Blind 75, your own list) shown as a radial growth view on the new-tab page
- "Next up" recommendations from a learner model ported from Drill (`~/Coding/embed`), each shown with its predicted solve rate and the evidence behind it
- Per-attempt factors: active time (reading vs coding), failed submissions before AC, editorial/solution peeks, hints, time to AC
- Auto-commits one commit per grade (solution + meta + dashboards + `drill/attempts.jsonl`) to a GitHub repo of your choice
- Local-first: everything lives in `chrome.storage.local`; GitHub sync is additive

## Install

1. Clone this repo
2. `chrome://extensions` → enable Developer mode → "Load unpacked" → select the `extension/` folder
3. Click the extension icon → Options → paste a GitHub Personal Access Token (`repo` scope) and your tracker repo as `username/repo`
4. Visit any `https://leetcode.com/problems/<slug>/` page and grade your attempt

## Goals and recommendations

Open a new tab: the ring graph shows everything you've solved. There's no button to set a goal any more. Goals you made in earlier versions still show as pills above the graph: click one to switch to it, or click the active one to edit or delete it.

**Next up** ranks unseen problems from LeetCode's catalog (refreshed weekly) with Drill's model:

- 1-D Elo ability per topic.
- A recall bonus on re-attempts that never inflates ability.
- Near variants of recent misses, offered after an hour and within a week, using LeetCode's curated *Similar Questions*. They're only offered if you're likely to pass them.
- A target of about 75% success.

`lib/model.js` documents every constant and the Drill experiment it comes from. The footer reports whether past predictions were honest.

## Importing your history

Options → **Import LeetCode history** pulls every submission from your LeetCode account using your existing login, so sign in to leetcode.com in Chrome first. It runs inside a LeetCode tab, opening one in the background if needed.

- Imported solves count toward goals and fill in the growth view and the daily tracker. The recommender learns from them too.
- Imported problems join your reviews a few a day (5 by default), longest-ago first, instead of all at once.
- Re-running only adds what's new.

## NeetCode

Your NeetCode progress syncs automatically. Open neetcode.io while logged in and visit any practice list. A small read-only script on neetcode.io reads the completed list NeetCode keeps in your browser. Those entries are LeetCode slugs, so they map onto the same problems.

NeetCode doesn't record dates, so synced problems form the trunk at the centre of the growth view and stay out of the daily tracker.

- Goals can track **NeetCode 150** and **NeetCode 250** directly.
- Next up links each problem to its NeetCode page.
- Options → *Open problems on* chooses whether clicks go to LeetCode or NeetCode.
- The list data is bundled in `extension/data/neetcode.json`. Refresh it with `node scripts/update-neetcode.mjs`.

## The new-tab page

It's deliberately minimal: a large ring graph of your solved problems on flat grey, and a faint ⚙ in the corner.

How to read the graph:

- **Rings** are difficulty: Easy inside, Medium in the middle, Hard outside. Each ring is one layer of evenly spaced dots.
- **Arcs** are topics. A dot's colour is its topic, brighter where you've solved more.
- **Lines** mean "built on". Each problem connects to the earlier problem in its topic it's most related to: a LeetCode *similar question* first, otherwise shared topics and NeetCode pattern. Along an arc, problems follow that tree, so a problem sits beside the one it built on, even on another ring. Faint lines through the middle link problems that span topics. Hover a problem to see what it grew from and why.
- **Phases** sit under the graph (e.g. "Company A 2026 · Company B 2026 · Unstructured"). Pick one to light up the problems you first solved during it; the rest fade but keep their places. Set phases in Options → *Prep phases*. Anything outside a phase, or solved only on NeetCode (no dates), is *Unstructured*. To seed them on first run without committing your own timeline, copy `extension/data/phases.example.json` to `phases.local.json` (git-ignored).

- **Rating a solve**: after an Accepted, the card in the middle of LeetCode shows the problem and its difficulty. Press 1–4 for how hard it felt (1 easy … 4 hard). The number flashes up, and the predictor learns from it. Every rated solve counts as solved. Esc keeps the solve without scheduling a review. If you opened the Editorial or Solutions before your Accepted, the card says so: that solve counts as help (the predictor treats it as a miss). If that's wrong, say a stray click on the tab, press **P** or *Not true* before rating and it counts as your own solve. Drag the card anywhere and it opens there next time; double-click it to put it back in the middle.
- **Mistakes and first try** (`lib/mistakes.js`): after an Accepted that came after a miss (a wrong submission or a Run that failed), a second card opens as the rating card closes and asks what tripped you up. Press every key that applies: **1** off-by-one, **2** edge case, **3** misread, **4** typo, **5** wrong idea, **6** too slow (press one again to undo it). Enter or Esc closes it, and it closes by itself 20 seconds after your last key. Each pick saves straight away. The first four are careless slips, the ones practice should drive to zero. The Path view shows your **first-try rate** this week (Accepted with no wrong submission first; a failed Run you caught yourself doesn't count against it) and the change from last week, and what tripped you up over the last 30 days. The coach reads the tags and the rate, and the tracker repo's README shows both, with each problem's review table naming what tripped you up.
- **Strength**: hover a topic's name for how likely you are to solve a typical Medium there and where it ranks ("your 2nd weakest topic"); an opened topic shows it in the middle. It's judged by how cleanly you solve: first-try Accepteds count most, wrong submissions before Accepted, a hard feel (your 1–4) or hints count for less. Runs count too: a Run that comes back with wrong output (or crashes) costs a third of a wrong submission, a compile error costs nothing. Nothing is drawn on the ring for it.
- **Due now, by area**: old problems that are due are grouped by topic and subtopic ("graphs · topological sort · 3 due"), each with one fresh problem of the same kind to try instead (aimed at about a 60% chance, preferring LeetCode's *Similar Questions* and NeetCode's lists). A clean solve counts as reviewing the older problems it covers: same subtopic or listed as similar, no harder than it, at most two wrong submissions (failed Runs count a third), no editorial. They're rescheduled as if you'd reviewed them, and the cover is noted on the card (not in its history). Click an area to see the old problems in it.
- **Codeforces** (opt-in): the extension is LeetCode only unless you tick *Use Codeforces* in Options → *Codeforces*; off, nothing is fetched from Codeforces and nothing from it is used anywhere. On, put your handle there too. Your submissions are read from Codeforces' public API (no login) every few minutes while you use the new tab and count as evidence for the predictor: a problem's rating is its difficulty, and its tags map onto the same concepts as LeetCode's, so practice on either site moves the same ability estimate. They're also in the Drill export, as Drill's own `cf:<contest>/<index>` items. The catalog ships as `extension/data/cf-catalog.json` (refresh with `node scripts/update-cf-catalog.mjs`) and updates weekly.
- **On Codeforces**: with Codeforces on and your handle set, problem pages get a small bar like LeetCode's. The clock shows how long you've been on the problem (a sitting ends after 3 hours away); click it to restart it, say after getting distracted, and the Accepted card's time counts from there. **template** copies a starting file with fast input/output, a `solve()` to fill in, the test-case loop when the statement has several tests, and the samples at the bottom. It's Python written for PyPy by default (bytes input, answers written once at the end; submit as PyPy 3-64), or C++ (Options → *Codeforces*). When you submit, the extension spots it and watches the verdict through the API: *testing… (test 7)* while it runs, then *Wrong answer on test 4* and the like, or on Accepted the rating card: 1 easy to 4 hard, S to star, Esc to close, the same keys as LeetCode. How hard it felt and the time from opening the problem feed the predictor just like a LeetCode rating, and the solve shows in Today, the path and the tracker at once instead of at the next sync.
- **Codeforces in the tracker**: with GitHub sync on, Codeforces goes into your tracker repo next to `leetcode/` and `quant/`. `codeforces/README.md` is a dashboard over all your history (solved count, by rating, top tags, the ICPC curriculum's progress, recent solves), and every problem you solve after connecting gets a folder like a LeetCode one: a README with its submissions (verdicts, wrong tries before Accepted, time from the first try), `meta.json`, and the accepted code, read from your submission page on codeforces.com (when it can't be read, the README links to it). History from before you connected stays in the dashboard only. The root README counts Codeforces too, and Codeforces days count in the new tab's daily activity and streak.
- **Today**: a daily set under the graph, 4 problems by default (− / + on either Today changes it, 2 up to 30; it keeps the set and what you've done, dropping unfinished problems from the end or adding new ones): problems from your current units on the path aimed at about a 65% chance, one stretch (about 40%) and one review, the sister for a Due-now area, so it also shrinks your backlog. It's picked once a day from LeetCode problems you haven't tried (and Codeforces ones, when that's on), no difficulty or predicted chance is shown (you go in blind, like an interview), what you've got Accepted on since gets a ✓ and drops to the bottom of the list (even after a peek, or if you never rated it), and ↻ swaps one. ✕ (on hover) gets rid of a problem for good: it's swapped for another of the same kind, nothing picks it again (Today, the coach, suggestions, review sisters), there's an Undo for a few seconds, and Options → *Hidden problems* lists them to show again. The header shows the set's progress and everything you've solved today ("3 of 4 · 6 solved today"). Beside it, the **day streak** counts days in a row you solved at least one problem (today joins it with your first solve), and a 16-week calendar is shaded by how many you solved each day; hover a day for the count, the day's set and the problems' names.
- **The path** (`lib/curriculum.js`): units of technique, each at a rating band, that open once the units they build on are done. LeetCode only (the default), it's 35 units from implementation and two pointers up to segment trees, lazy propagation, divide & conquer and harder DP: the ICPC syllabus minus the 18 units LeetCode has too few problems for (flows, FFT, suffix structures, heavy-light decomposition and the like; a test checks the list against the catalog). With Codeforces on it's the full 53-unit ICPC curriculum, with problems from both sites. Bands are on the Codeforces scale; a LeetCode problem's place on it comes from its difficulty (Easy ≈ 800–1200, Medium ≈ 1200–1900, Hard ≈ 1800–2600) and its acceptance rate within that. A unit is done after 5 clean solves in its band (few enough wrong submissions), 2 of them in its upper half, from the path's start day on. You work on two units at a time: the one you're furthest into and the next new one.
- **Path view**: the pills over the graph flip between *All practice* (your ring), any goals, and *Path*. The path is drawn the way the practice ring is, wide and flat, sized to the window so the first four of today's problems sit under it without scrolling (it measures where they really end, so wrapped titles, short windows and browser zoom are fine; a longer set runs below, so − / + don't resize it): the count in the middle, the topics named around the outside, and the units as nodes, each in its topic's arc on a ring for how many units it builds on (basics inside, the hardest outside), linked to what it builds on. Every problem you solve is a small dot branching out from the unit it fits best, away from the middle, coloured by topic and brighter when recent, so each unit grows as you work on it. A problem that uses several techniques also links to each other unit it counts toward (DP on trees: DP to trees), bowing through the middle like the ring's cross-topic links, so varied practice builds a dense web; hover a unit to light up its connections. Units you can't start yet are faint specks and the ones opening next are dotted. No rings are drawn. Only new dots pop in. Hover a unit or a dot for what it is; click a unit for problems to try, a dot to open that problem. Below it: today's problems, your day streak with a 16-week calendar and your longest streak, and one line from the coach. *Full path* unfolds the curriculum as a labelled skill tree. The path starts from scratch: units count only solves from the day you first opened it. If you're past the basics, move that back in Options → *Path* and your history fills it in.
- **Coach (Claude Code)**: Claude coaches the path through your own `claude` CLI, so there's no API key: it uses whatever account Claude Code is logged in with. With Codeforces off it coaches for LeetCode interviews (first-try correctness, edge cases, checking before submitting, speed); on, for the ICPC. It asks Opus by default; Options → *Coach* can switch it to Sonnet or Haiku. One-time setup, from the repo folder: `sh native/install.sh <extension id>` (Options → *Coach* shows the exact command with your id). That registers a small helper (`native/coach-host.mjs`) with Chrome, which the extension starts when it needs a plan; the helper runs `claude -p` with every tool off, no MCP servers, no saved session, in an empty temp folder, and with the plan's JSON schema. After a solve (at most every 20 minutes, and when Codeforces brings new submissions) Claude gets a summary: each unit's progress, your last 40 attempts (time, wrong submissions, failed Runs, how hard it felt, peeks), your strongest and weakest concepts, its previous plan, and a shortlist of problems to choose from. It sends back the units (or drills) to focus on, a higher solve target where you're shaky (3–10), up to three drill branches on the tree for a weakness it can point to, today's picks (listed in the coach panel, clickable, ✓ once solved, and in Today; it never says what they're about, which would spoil them), and a one- or two-sentence note shown over the tree, with past problems it names linked and its weak spots as small tags (what it saw is on hover). Everything is checked before it's used (unknown units, tags or problems are dropped, numbers clamped), and without the helper the curriculum runs on its own rules. `sh native/install.sh --uninstall` removes it.
- **Subtopics**: click a topic's name to open it. Its problems slide round to fill the ring, split by subtopic (trees → LCA, BSTs, tree DP, construction, level order, DFS), each with its own count. Click a subtopic for a problem to try there; Esc or *← all topics* goes back.
- **Stars**: ☆ on the rating bar (or **S**) marks a problem to come back to. *★ Starred* under the graph lights those up.
- **Topic labels** are clickable: you get a suggested next problem on that arc (within your goal when it has some), and *another* steps through the top few.
- The graph draws instantly from the last view and refreshes in the background.

Below the graph are the daily tracker, stats, Next up and your problem lists.

- **Zoom** the growth view with a pinch or ⌘/Ctrl+scroll.
- **Drag** to pan, **double-click** to zoom in, and use ⤢ to reset.
- Plain scrolling still scrolls the page.

Colours come from theme tokens in `newtab/newtab.css`.

## Problem catalog

`extension/data/catalog.json` is a bundled snapshot of LeetCode's ~4,100 problems, so recommendations work the moment the extension is installed. The background refreshes it weekly, which takes about 5 seconds. To regenerate the snapshot:

```bash
node scripts/update-catalog.mjs
```

## How the GitHub repo gets organized

```
<your-tracker-repo>/
├── README.md             # auto-generated dashboard (due today, streak, totals)
├── log.md                # chronological review log
├── stats.json            # aggregate counts
├── drill/attempts.jsonl  # every attempt in Drill's `attempts` schema
└── <site>/<slug>/
    ├── solution.<ext>    # latest editor contents at grade time
    ├── meta.json         # SR state + full grade history
    └── notes.md          # editable, optional
```

Every grade is one commit. Commit message format: `<site>/<slug>: <button> (<old interval> → <new interval>)`.
An Accepted verdict you never graded is committed by an hourly sweep after 30 minutes.

## Tests

```bash
npm test     # scheduler, learner model, background flows, growth layout, prep phases
```

## Project layout

See `SPEC.md` for phases and `CLAUDE.md` for architecture.
