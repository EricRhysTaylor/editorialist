# Architecture Drift Report — 2026-12-14

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `f7d16f4` (origin/main at audit time)
**Previous report:** `reports/2026-06-23-architecture-drift.md`
**Input reports loaded:** `reports/2026-12-14-codebase-health.md` (escalations), `reports/2026-10-17-codebase-health.md`, `reports/2026-09-01-codebase-health.md`, `reports/2026-10-19-post-3.0.3-hardening.md`, `reports/2026-10-19-mixed-batch-accounting.md`

---

## Executive summary

This track had not run since June, so this cycle covers 537 commits
and every release after 1.0.8 up to 3.7.0. The seams mostly hold: commands are still
registered in one place, decisions go through one state machine with
rollback, and the new hover-help component is lifecycle-safe and works in
pop-out windows. The drift is concentrated in `main.ts`, which absorbed the
new planner, manuscript-targeting, Word-reply and backup features as about
55 new methods and grew back to 4,169 lines after the October shrink (#1).
`core/` has picked up two more Obsidian-facing files (#2). The matcher reports
quote- and dash-tolerant hits as "exact," which hides how confident a match
really is (#3). That is the root of the doctrine defect in CH-2026-12-14-#1.

---

## Architecture map snapshot

- `commands/` — one module, `src/commands/Commands.ts:4-116`, 17 commands, names from the i18n catalog; README list matches.
- `controllers/` — still absent. Controller work is split between `main.ts` and `orchestrators/` (the prompt's scope still lists this folder).
- `core/` — 46 files plus `planning/`, `review/`, `status/`, `word/` subfolders. Mostly pure; 8 non-test files import `obsidian` (6 in June).
- `models/` — 5 data-shape files (contributors, Editorialisms, pending-edit segments, imports, suggestions).
- `orchestrators/` — 10 classes: review actions, batch processing, sessions, end-round, pending edits, cut files, anchor navigation, scene context, toolbar overlay, contributor management.
- `services/` — registry (5 sub-managers), Editorialism files, editorial projects, backups and restore, manuscript reassociation, RT book goals, word counting, plugin-data migration.
- `state/` — `ReviewStore`, `ContributorDirectory`, two debouncers. No new state module for the planner; planner data is read through `main.ts` and services.
- `ui/` — 60 files: 6 registered views (Today, editor engagement, author planner, line edits, Editorialisms, pending edits), settings tab, modals, primitives (now including `HoverHelp`, `DotPopover`, `DayGrid`, `EditMatrix`). 18 UI files import the plugin class directly.
- `main.ts` — 4,169 lines, ~258 methods; `onload` alone is 200 lines (`src/main.ts:517-716`).

---

## Findings

### AD-2026-12-14-#1 — `main.ts` is again the home for every new feature's policy

- **Status:** Confirmed
- **Concerns:** ownership | orchestration | boundary
- **Category:** stabilization
- **Severity:** ORANGE (chronic, regrown, multi-feature drift)
- **Confidence:** High
- **Risk:** The June report said to escalate if `main.ts` grew again; it grew
  from 3,354 to 4,169 lines since October 17 (+815, 59 commits touching it).
  About 55 new methods cover manuscript reconnection
  (`previewManuscriptReconnection`, `applyManuscriptReconnection`), Word
  replies (`saveRepliesInWordFile`, `keepWordFile`, `saveEditorResponseFile`),
  backups (`saveEditorialistBackup`, `restoreEditorialistBackup`,
  `src/main.ts:3890-3982`), the planner and Today (`collectVaultPlans`,
  `applyVaultSchedule`, `recordWordGoals`, `startNewEditRound`,
  `collectEditMatrix`) and dot popovers. 18 UI files call into the plugin
  class directly, so every one of these becomes part of an implicit API
  between views and the plugin shell. Each new feature makes review of the
  file slower and hides which component owns a rule.
- **Effort:** L as a whole; each slice is M
- **Evidence:** `git diff --stat 19db449 f7d16f4 -- src/main.ts` (947+/131−);
  `src/main.ts:517-716` (`onload`), `src/main.ts:3890-3982` (backup policy
  and recovery notices), `src/main.ts:538-543` (six views wired here).
  Size history from prior reports: 3,104 (06-08) → 4,140 (08-18) → 4,245
  (09-01) → 3,354 (10-17) → 4,169 (now).
- **Suggested next action:** Escalate to the Refactor Board. Smallest
  clarifying change: move the two newest self-contained slices out first —
  backup save/list/restore into the existing `services/EditorialistBackup` /
  `RestoreEditorialistBackup` pair, and manuscript reconnection into
  `ManuscriptReassociationService` — leaving thin delegates in `main.ts`.
  Schedule, not a Sunday cleanup.
- **Cycles seen:** 3 in this track's lineage (AD 06-23 as #2, plus CH reports every cycle) — auto-promoted

### AD-2026-12-14-#2 — `core/` keeps gaining Obsidian-facing files

- **Status:** Confirmed
- **Concerns:** boundary
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** `core/` is meant to be pure domain logic. Six files imported
  `obsidian` in June; now eight. New: `ManuscriptTarget.ts` (resolves the
  manuscript from vault and RT data) and `VaultFolders.ts` (creates folders).
  Pure logic and vault I/O mixed together need Obsidian mocks to test and
  blur where writes happen.
- **Effort:** M, opportunistic
- **Evidence:** `src/core/ManuscriptTarget.ts:35`
  (`resolveManuscriptTarget(app: App, …)`), `src/core/VaultFolders.ts:39`,
  plus the June six: `CutArchiveService.ts`, `ImportEngine.ts`,
  `VaultScope.ts`, `InquiryBriefContext.ts`, `PendingEditsCollector.ts`,
  `PendingEditsSegments.ts`.
- **Suggested next action:** Stop the count growing: the next new
  vault-touching helper goes in `services/`. Move `VaultFolders.ts` to
  `services/` when next touched (small, few callers). No mass move.
- **Cycles seen:** 2

### AD-2026-12-14-#3 — The matcher has one word, "exact," for two levels of confidence

- **Status:** Confirmed
- **Concerns:** matching | terminology | fallback
- **Category:** doctrine correction
- **Severity:** YELLOW (the doctrine defect it causes is counted once, as CH-2026-12-14-#1)
- **Confidence:** High
- **Risk:** A byte-exact hit and a hit found only after ignoring quotes,
  dashes, spacing and italics are both returned as `matchType: "exact"`; only
  the human-readable `reason` differs. Every apply path checks
  `matchType === "exact"`, so the type no longer says how sure the match is.
  The "already applied" path uses a third rule (first fuzzy hit, no
  uniqueness), and anchor location (`EditorialismAnchorLocator`) uses the
  same fuzzy helper with its own filtering. There is still one entry point
  per purpose, but the tolerance each one accepts is not visible in the type.
- **Effort:** S-M
- **Evidence:** `src/core/MatchEngine.ts:463-477` (byte-exact → `"exact"`),
  `src/core/MatchEngine.ts:496-507` (normalized → also `"exact"`),
  `src/core/MatchEngine.ts:26-42` and `:527-541` (already-applied, first hit),
  `src/core/EditorialismAnchorLocator.ts:57`,
  `src/core/OperationSupport.ts:63,226,262,319` (apply gates),
  `src/models/ReviewSuggestion.ts:37` (`MatchType`).
- **Suggested next action:** Fix CH-2026-12-14-#1 first (uniqueness for
  already-applied). Then decide whether normalized hits deserve their own
  match type or a flag; do not change apply behaviour without the owner.
- **Cycles seen:** 1

### AD-2026-12-14-#4 — Toolbar Shift/Cmd tracking listens only on the main window

- **Status:** Hypothesis (code read; not tested in a pop-out)
- **Concerns:** cleanup | boundary
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** The review toolbar is placed in the editor's own document
  (`ToolbarOverlayController.ts:86`, pop-out aware), and hover help listens
  in every window (`src/main.ts:566`). But the modifier tracker adds its
  key listeners only to the global `window`. In a pop-out editor, holding
  Shift probably does not switch the toolbar to its Shift actions. Teardown
  itself is correct (AbortController).
- **Effort:** S
- **Evidence:** `src/ui/toolbar/ToolbarKeyTracker.ts:63-95`,
  `src/orchestrators/ToolbarOverlayController.ts:86`, `src/main.ts:566`.
- **Suggested next action:** Check in a pop-out window first. If confirmed,
  listen on the toolbar's own window (or every window, like hover help).
- **Cycles seen:** 1

### AD-2026-12-14-#5 — Round, batch and pass name the same thing; panel names disagree

- **Status:** Confirmed
- **Concerns:** terminology | command
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Authors read "End current round — removes the current batch"
  (README) and "the response window for a pass." Code uses `batch`,
  `sweep`, `round` and `pass` for overlapping ideas. Command names are
  uneven: "Open line edits" (no "panel", internally `ReviewPanel`), "Open
  editorialism panel", "Open pending edits panel". The command id
  `open-revision-plan` now opens "Editor engagement" (ids must stay stable
  for hotkeys, so that one is fine).
- **Effort:** S to decide; no mass rename
- **Evidence:** `src/i18n/locales/en.ts` (`commands.*` keys),
  `src/commands/Commands.ts:5-8`, `README.md:70-90`.
- **Suggested next action:** Pick a canonical author-facing word for
  "one set of imported feedback" (round or batch) and make command names
  consistently drop or keep "panel". Flag only; do not rename code.
- **Cycles seen:** 1

### AD-2026-12-14-#6 — Commands, decision rollback and hover help are healthy

- **Status:** Confirmed
- **Concerns:** command | cleanup | state
- **Category:** no action
- **Severity:** GREEN
- **Confidence:** High
- **Risk:** Low.
- **Effort:** none
- **Evidence:** all 17 commands in `src/commands/Commands.ts`, none
  registered elsewhere, no default hotkeys; every decision path
  (accept/reject/rewrite/defer/bulk) goes through `ReviewMutationScope` and
  `repairFailedDecision` (`src/core/review/ReviewStateMachine.ts:196-320`);
  `HoverHelp` is started and stopped with the plugin, removes its listeners
  per window and drops closed windows (`src/ui/primitives/HoverHelp.ts:114-163`,
  `src/main.ts:520,566,727`); intervals use `registerInterval`
  (`src/main.ts:645,1633`, `src/ui/TodayPanel.ts:62`,
  `src/ui/RevisionPlanPanel.ts:224`). No UI file calls `ReviewStore`
  setters directly.
- **Suggested next action:** Keep these patterns for new work.
- **Cycles seen:** 2 (commands GREEN in June too)

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `AD-2026-12-14-#1` `main.ts` hub | Regressed (shrank to 3,354 on 10-17; back to 4,169) and Chronic hotspot |
| `AD-2026-12-14-#2` `core/` Obsidian imports | Carried over from AD-2026-06-23-#1, worsening (6 → 8 files); 2nd cycle |
| `AD-2026-12-14-#3` "exact" covers two confidence levels | New |
| `AD-2026-12-14-#4` main-window-only key tracking | New |
| `AD-2026-12-14-#5` round/batch/pass terminology | New |
| `AD-2026-12-14-#6` commands, rollback, hover help | Stable or improving |
| Modal ownership (AD-2026-06-23-#3) | Stable or improving (not re-flagged; `PromiseModal` pattern still used) |

Notes:

- `#2` — no taxonomy bucket fits "flagged, not fixed, fewer than three
  cycles." It becomes a Chronic hotspot if it appears next cycle.

---

## Cross-cycle patterns

| ID | Title | Cycles seen | Current severity | Escalate? |
|---|---|---:|---|---|
| `AD-2026-12-14-#1` | `main.ts` feature-policy hub | 3+ | ORANGE | Yes — Refactor Board |
| `AD-2026-12-14-#2` | `core/` holds vault-facing code | 2 | YELLOW | Next cycle if count grows |
| `AD-2026-12-14-#6` | Centralized commands | 2 | GREEN | No |

---

## Do Nothing / Monitor

- **Six registered views.** Today, editor engagement and author planner
  were added since June; the author planner reuses `RevisionPlanPanel` with
  a flag (`src/main.ts:540`). Not drift yet. Trigger: the flag starts
  branching render logic in more than a few places.
- **UI files importing the plugin class (18).** The cost shows up in #1,
  not on its own. Trigger: a view that needs a mock of the whole plugin to
  test.
- **Planner state lives outside `state/`.** Plans and engagements are read
  through services on demand; no divergent cache found in this pass.
  Trigger: two views disagreeing on the same plan after an edit.

---

## Product Doctrine Check

- Author control: OK — backup restore and destructive actions confirm first.
- Local-first: OK — no network code in `src/`.
- Manuscript safety: OK — no new silent prose writes found in reviewed paths.
- Conservative suggestion matching: Concern — the guessed "already applied" (CH-2026-12-14-#1), made possible by #3. Counted once, in the Codebase Health report.
- Bulk action safety: OK.
- Contributor transparency: OK, with the caveat in CH-2026-12-14-#1.
- Obsidian-native behavior: OK — lifecycle-safe listeners and intervals; `detachLeavesOfType` only on an explicit close (`src/main.ts:451-453`), not in `onunload`.
- Submission compliance: OK — `npm run check` passes.

---

## Escalations to Refactor Board

- `AD-2026-12-14-#1` — `main.ts` regrew 24% in eight weeks; schedule extraction of backup and reconnection slices first.
- `AD-2026-12-14-#3` — decide whether normalized matches get their own type before more apply paths are added.

---

## Next cycle

- Run on (date): 2026-12-21
- Specific seams to re-check: `main.ts` size and new methods; `core/` obsidian-import count; the already-applied path after any fix; pop-out toolbar Shift behaviour.
- Prompt/template notes: the prompt's scope lists `src/controllers/`, which has not existed since at least June; consider removing it.
- If skipping this cadence, why: —
