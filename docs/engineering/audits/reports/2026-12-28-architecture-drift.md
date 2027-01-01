# Architecture Drift Report — 2026-12-28

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `f18ba5c` (origin/main at audit time)
**Previous report:** `reports/2026-12-21-architecture-drift.md`
**Input reports loaded:** `reports/2026-12-28-codebase-health.md` (escalations), `reports/2026-12-21-codebase-health.md`

---

## Executive summary

The new separate-review storage is well-shaped where it lives in `services/`
(`ExternalReviewStore`, `ReviewMigration`), but its wiring went into
`main.ts`'s `onload` instead of an orchestrator, undoing last week's progress:
`main.ts` +436 lines and `onload` 201 → 382 (#1, regressed). `core/` gained a
ninth Obsidian-facing file (#2). Accepted-edit records added a second way to
find text in a note, beside `MatchEngine`, that now decides whether an
accepted edit stays accepted (#5). Last week's two owner decisions (#5
terminology, #6 tab closing) were made and shipped in PR #52, though the new
migration command brings "batch" back (CH-2026-12-28-#4).

---

## Architecture map snapshot

- `commands/` — one module, `src/commands/Commands.ts`, 19 commands (+2: move reviews out of scenes, archive or restore a separate review), no `addCommand` elsewhere, no default hotkeys.
- `controllers/` — still absent; controller work is split between `main.ts` and `orchestrators/`.
- `core/` — 9 non-test files import `obsidian` (was 8; new `StudioThreads.ts`). New pure modules: `ProseScanner`, `CommentCheck`, `PrivateSections`, `AppliedChange`, `OpenNoteText`, `review/ExternalReviewPackage`.
- `models/` — `ReviewSuggestion` and `ContributorProfile` now carry `AppliedChange`.
- `orchestrators/` — 13 classes, unchanged set.
- `services/` — new `ExternalReviewStore` (639 lines) and `ReviewMigration` (609); `ReviewRegistryService` +321 to 1,759.
- `state/` — `ReviewStore`, `ContributorDirectory` (+85).
- `ui/` — 19 UI files import the plugin class (was 18). `ReviewPanel.ts` −291.
- `main.ts` — 4,634 lines (+436); `onload` 382 lines (`src/main.ts:575-956`), including the separate-review setup at `:592-754`.

---

## Findings

### AD-2026-12-28-#1 — Separate-review wiring landed inside `onload`; `main.ts` growth is back

Next step: for Code cleanup

- **Status:** Confirmed
- **Concerns:** ownership | orchestration
- **Category:** stabilization
- **Severity:** ORANGE (chronic; regressed)
- **Confidence:** High
- **Risk:** Last week growth had slowed to +29 and two slices had moved out.
  This week the store construction, registry hooks, a debounced reload timer,
  vault create/modify/delete/rename listeners, a busy/dirty lock and both new
  commands' flows (with their dialogs and Notices) were written as closures
  inside `onload`. They can't be unit-tested without the plugin, and the lock
  and timer state is invisible to the rest of the class (see #6). The Studio
  host adapter suggested last week was not moved.
- **Effort:** M for this slice
- **Evidence:** `git diff --numstat 40149cb f18ba5c -- src/main.ts` (+577/−141);
  `src/main.ts:592-754`.
- **Suggested next action:** Move `startReviewFiles` and its closures into a
  `ReviewFilesOrchestrator` beside `ExternalReviewStore`, exposing
  `moveReviewsOutOfScenes`, `manageSeparateReviews` and `dispose`. No behaviour
  change.
- **Cycles seen:** 5 in this lineage

### AD-2026-12-28-#2 — `core/` now holds nine Obsidian-facing files

Next step: for Code cleanup

- **Status:** Confirmed
- **Concerns:** boundary
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Count rose 8 → 9: the new `StudioThreads.ts` imports `App`. Last
  week new `core/` modules were all pure; this one is not. The `VaultFolders.ts`
  move is in open PR #45, not on main.
- **Effort:** S per file
- **Evidence:** `src/core/StudioThreads.ts:1`; the other eight as listed on 12-21.
- **Suggested next action:** Land PR #45; pass the vault reads into
  `StudioThreads` from its caller (or move it to `services/`).
- **Cycles seen:** 4 (06-23, 12-14, 12-21, now)

### AD-2026-12-28-#3 — "exact" still names two levels of match confidence

Next step: for Code cleanup

- **Status:** Confirmed
- **Concerns:** matching | terminology
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Unchanged. Byte-exact and quote/dash-normalized hits are both
  `matchType: "exact"`; only `reason` differs.
- **Effort:** S-M
- **Evidence:** `src/core/MatchEngine.ts` (`resolveTextTarget`),
  `src/models/ReviewSuggestion.ts` (`MatchType`).
- **Suggested next action:** Internal `normalized: true` flag on normalized
  hits; no apply-behaviour change.
- **Cycles seen:** 3

### AD-2026-12-28-#4 — Toolbar Shift/Cmd tracking listens only on the main window

Next step: for Code fixes

- **Status:** Hypothesis (code read; not tested in a pop-out)
- **Concerns:** cleanup | boundary
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** Unchanged on main; fix is in open PR #45. In a pop-out editor,
  holding Shift probably does not switch the toolbar to its Shift actions.
- **Effort:** S
- **Evidence:** `src/ui/toolbar/ToolbarKeyTracker.ts:69-95`.
- **Suggested next action:** Land PR #45.
- **Cycles seen:** 3

### AD-2026-12-28-#5 — Accepted-edit records are a second text locator beside `MatchEngine`

Next step: for Code cleanup

- **Status:** Confirmed (structure); Hypothesis (risk)
- **Concerns:** matching | ownership
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** `AppliedChange` finds an accepted edit by the text on each side of
  it and a fingerprint. It is now used both to place a card
  (`ReviewEngine`) and to decide whether an accepted decision stays accepted or
  reopens (`ReviewRegistryService`). It never writes to a note, and it is
  heavily tested (214 cases), so this is not a doctrine problem today. But it
  is a second matching strategy with its own tolerances (40-character sides,
  200-character start), and nothing marks which one is authoritative if they
  disagree about the same passage.
- **Effort:** S
- **Evidence:** `src/core/AppliedChange.ts:1-40`,
  `src/core/ReviewEngine.ts:84-96`, `src/services/ReviewRegistryService.ts:912`.
- **Suggested next action:** A header comment in `AppliedChange.ts` and
  `MatchEngine.ts` stating the split (MatchEngine for pending suggestions,
  AppliedChange only for decided ones) and a guard test that apply paths never
  call `findAppliedChange`.
- **Cycles seen:** 1

### AD-2026-12-28-#6 — A review reload can run after the plugin unloads

Next step: for Code fixes

- **Status:** Hypothesis (traced; Low confidence)
- **Concerns:** cleanup
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Low
- **Risk:** The unload cleanup clears only the timer that exists at unload. If
  the plugin is disabled while a migration or archive is running, the
  `finally` of `exclusive` can call `schedule()` afterwards and start a new
  500 ms timer, which then reloads review files, may save plugin data and
  refreshes views on an unloaded plugin.
- **Effort:** S
- **Evidence:** `src/main.ts:644` (`this.register(() => window.clearTimeout(timer))`),
  `src/main.ts:645-659` (`finally { … schedule(…) }`).
- **Suggested next action:** Set an `unloaded` flag in the registered cleanup
  and have `schedule` return early when it is set. Folds into #1's move.
- **Cycles seen:** 1

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `AD-2026-12-28-#1` `main.ts` hub | Regressed (growth had slowed to +29; now +436 and `onload` doubled) |
| `AD-2026-12-28-#2` `core/` Obsidian imports | Chronic hotspot (fourth cycle; count 8 → 9) |
| `AD-2026-12-28-#3` "exact" covers two confidence levels | Chronic hotspot (third cycle, low risk) |
| `AD-2026-12-28-#4` main-window-only key tracking | Chronic hotspot (third cycle; fix waiting in PR #45) |
| `AD-2026-12-28-#5` second text locator | New |
| `AD-2026-12-28-#6` reload timer after unload | New |
| `AD-2026-12-21-#5` round/batch/pass terminology | Previously resolved, resurfaced — decided 12-24, fixed by PR #52; "batch" back in new text (CH-2026-12-28-#4) |
| `AD-2026-12-21-#6` panel switching closes main-area tabs | Stable or improving — fixed by PR #52 |

---

## Cross-cycle patterns

| ID | Title | Cycles seen | Current severity | Escalate? |
|---|---|---:|---|---|
| `AD-2026-12-28-#1` | `main.ts` feature hub | 5 | ORANGE | Already with Refactor Board |
| `AD-2026-12-28-#2` | `core/` holds vault-facing code | 4 | YELLOW | Already with Refactor Board |
| `AD-2026-12-28-#3` | "exact" naming | 3 | YELLOW | No |
| `AD-2026-12-28-#4` | Pop-out key tracking | 3 | YELLOW | No (fix in PR #45) |

Note: three chronic items (#2, #4, CH #1/#2) are fixed in PR #45, open since
2026-12-20 after Eric's approval. The cheapest improvement next week is landing it.

---

## Do Nothing / Monitor

- **Separate reviews as a third import destination.** They go through the same
  `ImportEngine.importBatch`, with the store attached as `externalReviews`; not
  a duplicated orchestrator. Trigger: the store gaining its own parse or match.
- **Migration as a vault-writing service.** `ReviewMigration` writes scenes with
  `vault.process` only after the author's confirmation and a backup, and its
  rollback checks each scene is still at its before or after text. Trigger: any
  call path that runs it without the dialog.
- **Healthy patterns (GREEN).** Commands in one place; new vault listeners use
  `registerEvent`; `RevisionPlanPanel` and `EditorResponseModal` clear their
  timers; the review store trashes only byte-identical files it wrote. Trigger:
  any of these bypassed.

---

## Product Doctrine Check

- Author control: OK — both new commands are explicit and confirmed; archive/restore is reversible.
- Local-first: OK — no network code.
- Manuscript safety: OK — migration is backed up, confirmed and rolls back conservatively.
- Conservative suggestion matching: OK — `AppliedChange` decides only decided-suggestion status and never writes (#5 is a clarity item).
- Bulk action safety: OK.
- Contributor transparency: OK.
- Obsidian-native behavior: OK — `detachLeavesOfType` not in `onunload` (`src/main.ts:501` closes the review panel on request); see #6 for one timer.
- Submission compliance: OK — `npm run check` passes.

---

## Escalations to Refactor Board

- `AD-2026-12-28-#1` — separate-review wiring out of `onload` first, then the Studio host adapter.
  Next step: for Code cleanup
- `AD-2026-12-28-#2` — fourth cycle; stop new `core/` files importing `obsidian`.
  Next step: for Code cleanup

---

## Next cycle

- Run on (date): 2027-01-04
- Specific seams to re-check: `onload` length; `core/` obsidian-import count; PR #45 landed; any new caller of `findAppliedChange`.
- Prompt/template notes: the prompt's scope still lists `src/controllers/`, which does not exist; consider removing it.
- If skipping this cadence, why: —
