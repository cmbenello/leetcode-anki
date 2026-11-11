# Claude Code session starter — LeetCode Anki

Paste this at the start of a new session.

---

You're working on `leetcode-anki/`, a Manifest V3 Chrome extension that adds Anki-style spaced repetition to LeetCode + auto-commits progress to a user-specified GitHub repo.

Read these in order before doing anything:
1. `SPEC.md` — phases and success criteria
2. `CLAUDE.md` — architecture, storage shape, current phase

Current focus: **accuracy on LeetCode** (Phase 5: what trips you up, first-try rate). Phases 1, 2, 4, 6 and 7 are built, and so is the daily path + coach (Phase 8). The extension is LeetCode only by default: Codeforces is opt-in and ICPC is no longer the goal. Check SPEC.md for what's open before starting something new.

Conventions:
- Vanilla JS/HTML, no build tooling, no frameworks
- All state in `chrome.storage.local` (the service worker dies; module-level vars don't survive)
- SM-2 scheduler; you rate a solve with keys 1–4 (how hard it felt), S stars it, Esc keeps the solve without a review
- Single GitHub commit per grade event via the Git Data API (a tree with inline contents → commit → ref)
- Mark SPEC.md checklist items `[x]` when done

Manual test loop:
1. `chrome://extensions` → "Load unpacked" → select `extension/`
2. Visit `https://leetcode.com/problems/two-sum/`
3. Submit an Accepted solution: the rating card appears; press 1–4
4. Check storage in DevTools → check the tracker repo for a new commit
5. `npm test` runs every suite (no browser needed)

If GitHub sync fails, surface the error in the widget; never lose review state because of a network error.
