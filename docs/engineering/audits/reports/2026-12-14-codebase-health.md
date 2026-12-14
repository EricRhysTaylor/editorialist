# Codebase Health Report — 2026-12-14

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `f7d16f4` (origin/main at audit time)
**Build status at audit time:** `npm run check` pass · `npm run typecheck` pass (inside check) · `npm test` pass — 155 files / 1,827 tests. `npm run build` not run (forbidden for audits), so `main.js` size was not measured.
**Previous report:** `reports/2026-10-17-codebase-health.md`

---

## Executive summary

The mechanical gates are fully green and the test suite grew from 1,252 to
1,827 tests since the last report. Eight weeks and 216 product commits
(engagement planner, Today, edit grid, Fill my days, Word round-trip, backups,
manuscript targeting, own hover component) landed in between, and size grew
with them: `src/main.ts` is back to 4,169 lines (+24%), `styles.css` grew 39%,
and functions over 80 lines went from 45 to 59. One confirmed matching defect
violates the conservative-matching doctrine (#1): a suggestion can be marked
"already reflected in the manuscript" because a short revised phrase happens
to appear somewhere else in the scene. Overall: healthy gates, worsening size
trend, one doctrine fix worth doing now.

---

## Top metrics

Previous-cycle figures are the 2026-10-17 baseline at `19db449`. The gap is
eight weeks, not one, so the 10% week-over-week growth rule does not apply
directly; growth is noted against the prior report.

| Metric | This cycle | Prev cycle | Δ |
|---|---:|---:|---:|
| Non-test source files | 177 | 123 | +54 |
| Largest TS file (lines) | 4,169 (`src/main.ts`) | 3,354 (`src/main.ts`) | +815 |
| `src/main.ts` (lines) | 4,169 | 3,354 | +24% |
| `styles.css` (lines) | 12,508 | 8,851 | +41% |
| Files > 600 lines | 18 | 13 | +5 |
| Functions ≥ 80 lines (AST) | 59 | 45 | +14 |
| Dead exports (zero references) | 0 | 0 | — |
| Exports used only in their own file | 186 (36 values, 150 types) | not recorded | — |
| Unused CSS classes | 0 (css-audit pass) | 0 | — |
| `// TODO` / `// FIXME` count | 2 | 2 | — |
| `// SAFE:` exceptions | 8 | 5 | +3 |
| `main.js` size (KB) | not measured (build not run) | ~649 | — |
| `styles.css` size (KB) | 307 | 220 | +39% |
| Tests | 1,827 / 155 files | 1,252 / 100 files | +575 |

### Ten largest production TypeScript files

| Lines | File | Δ vs 10-17 |
|---:|---|---:|
| 4,169 | `src/main.ts` | +815 |
| 2,823 | `src/ui/ReviewPanel.ts` | +224 |
| 1,870 | `src/ui/EditorialistSettingTab.ts` | +43 |
| 1,705 | `src/ui/EditorialistModal.ts` | +65 |
| 1,416 | `src/services/ReviewRegistryService.ts` | +173 |
| 1,204 | `src/core/ImportEngine.ts` | +62 |
| 871 | `src/ui/panels/ReviewPanelIdleSections.ts` | +22 |
| 841 | `src/ui/RevisionPlanPanel.ts` | new to top 10 |
| 815 | `src/ui/EditorialProjectPanel.ts` | new to top 10 |
| 808 | `src/ui/Toolbar.ts` | −11 |

### Longest functions (top 8)

| Lines | Location |
|---:|---|
| 421 | `src/ui/Toolbar.ts:118-538` `createReviewToolbarElement` |
| 260 | `src/ui/ReviewPanel.ts:242-501` `render` |
| 222 | `src/core/ContributorBrandMarks.ts:117-338` `renderContributorBrandMark` (SVG data; exempt in spirit) |
| 200 | `src/main.ts:517-716` `onload` |
| 173 | `src/core/planning/AutoSchedule.ts:71-243` `draftSchedule` (new) |
| 166 | `src/core/word/WordTrackedChanges.ts:182-347` `convertWordTrackedChanges` (new) |
| 161 | `src/ui/EditorialistSettingTab.ts:916-1076` `renderInventorySection` |
| 151 | `src/services/registry/SweepRegistryManager.ts:224-374` `buildFromSceneInventory` |

### Banned-pattern sweep (complements the gates)

`console.log` 0 · `innerHTML`/`outerHTML`/`insertAdjacentHTML` 0 · inline
`style.foo =` 0 · hex colors outside `ContributorBrandMarks.ts` 0 ·
`@ts-ignore` 0 · `@ts-expect-error` 1 (`src/main.ts:2865`, explained on the
same line) · untyped `any` 0 · `.only`/`.skip` in tests 0 · snapshot tests 0 ·
NUL bytes in `src/` 0 (CH-2026-09-01-#1 stays fixed). No gate gaps found.

---

## Findings

### CH-2026-12-14-#1 — "Already applied" is guessed from a phrase that can appear anywhere in the scene

- **Status:** Confirmed (reproduced with a throwaway probe test run from outside the repo; no repo file changed)
- **Category:** doctrine correction
- **Severity:** ORANGE (Product Doctrine pillar 4, conservative matching)
- **Confidence:** High
- **Risk:** When a suggestion's Original text is no longer in the note (the
  author rewrote the passage), `resolveTextTarget` falls back to looking for
  the suggestion's Revised text anywhere in the note, takes the **first**
  normalized hit with no uniqueness or length check, and labels the target
  `already_applied`. `resolveSuggestionStatus` then sets the status to
  `accepted`, and `ReviewEngine.finalizeStatuses` shows "Already reflected in
  the manuscript." Probe results at `f7d16f4`:
  - Note "He was tired. She walked to the door and left. Later, he was tired
    again." with Original "He was exhausted beyond words." / Revised "He was
    tired." → `already_applied`, status `accepted`.
  - Note "She smiled. The rain fell. She smiled." with Original "She grinned
    widely." / Revised "She smiled." (two hits) → `already_applied`, status
    `accepted`.
  The manuscript itself is not changed, but an ambiguous suggestion is
  silently counted as accepted instead of staying unresolved for the author
  to decide, and probably shows in the contributor's accepted figures
  (Hypothesis; not traced end to end). Short
  revisions (a single sentence or phrase) are exactly the common case.
- **Effort:** S (a few hours with tests)
- **Evidence:** `src/core/MatchEngine.ts:26-42` (`findFirstFuzzyRange` returns
  the first hit), `src/core/MatchEngine.ts:527-541` (fallback with no
  uniqueness check), `src/core/MatchEngine.ts:594-599` (status becomes
  `accepted`), `src/core/ReviewEngine.ts:73-79`. The add-only short-circuit at
  `src/core/MatchEngine.ts:443-461` is safer (Revised must contain Original) but
  also takes the first of several hits. Existing tests
  (`src/core/MatchEngine.alreadyApplied.test.ts`) cover only true positives.
- **Suggested next action:** Require exactly one normalized occurrence of the
  Revised text before reporting `already_applied` (otherwise fall through to
  approximate/none), and add the two probe cases above as regression tests.
  Consider a minimum length or requiring the Revised text to sit where the
  Original used to be. Not a Sunday-cleanup item: it changes matching
  behaviour and needs the owner's decision.

### CH-2026-12-14-#2 — Size and long-function growth resumed across the new planner and Word features

- **Status:** Confirmed (measurements)
- **Category:** no action (monitor), with escalation
- **Severity:** YELLOW
- **Confidence:** High for measurements; no measured performance cost
- **Risk:** Functions ≥ 80 lines rose 45 → 59; five more files crossed 600
  lines. The two oldest outliers grew again: `createReviewToolbarElement`
  (421 lines, was 389 in June) and `ReviewPanel.render` (260). New long
  bodies arrived with new features (`draftSchedule` 173,
  `convertWordTrackedChanges` 166, `writeWordReplies` 138,
  `draftVaultSchedule` 138). Long branches are where untested combinations
  hide.
- **Effort:** No change now
- **Evidence:** tables above; `src/ui/Toolbar.ts:118-538`,
  `src/ui/ReviewPanel.ts:242-501`, `src/core/planning/AutoSchedule.ts:71-243`.
- **Suggested next action:** None this week. `main.ts` regrowth is escalated
  to Architecture Drift (AD-2026-12-14-#1).

### CH-2026-12-14-#3 — Silent error swallows flagged on 2026-09-01 are still in place

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Three of the four sites from CH-2026-09-01-#12 are unchanged.
  The clipboard import still turns any failure — a parser crash, an
  `inspectBatch` error, or a failed contributor-profile save — into "nothing
  to import," so an author with a real review on the clipboard sees no import
  and no reason. The other two hide a corrupt Radial Timeline data file and a
  failed note read behind "no scope" / "no brief."
- **Effort:** S (2-3 hours)
- **Evidence:** `src/orchestrators/ReviewBatchProcessor.ts:129-162`
  (outer `catch { return null; }`; the clipboard-read catch at `:122-126` is
  intended), `src/core/VaultScope.ts:238-243`,
  `src/core/InquiryBriefContext.ts:74-76`.
- **Suggested next action:** In `loadClipboardReviewBatch`, keep returning
  `null` for the expected empty/template cases but `console.error` and show a
  Notice for unexpected throws. For the other two, log with `console.warn`
  so failures are at least visible. Small and safe for Sunday cleanup.

### CH-2026-12-14-#4 — Stale TODO and misleading comments in the matcher

- **Status:** Confirmed
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** `src/core/MatchEngine.ts:602` says "TODO Phase 2: add normalized
  matching fallback after the exact path is proven" (dated 2026-03-27). That
  fallback has shipped (`findFuzzyMatches`, `src/core/MatchEngine.ts:496-507`).
  A future reader may "add" a second normalization layer. The other TODO
  (`src/orchestrators/ReviewActionsOrchestrator.ts:258`, 2026-09-03, rewrite
  capture) is a real deferred feature, over 30 days old.
- **Effort:** S (minutes)
- **Evidence:** as cited; `git blame` dates.
- **Suggested next action:** Delete or rewrite the stale TODO at
  `MatchEngine.ts:602`. Leave the rewrite-capture TODO, or move it to a doc,
  at the owner's choice. Safe for Sunday cleanup.

### CH-2026-12-14-#5 — "Not found" decided by sniffing a human-readable message

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Carried over from CH-2026-09-01-#12's related note. Whether a cut
  is treated as done, and the tone a card shows, still depends on the English
  reason text containing "not found". Rewording a reason (the i18n migration
  is in progress) silently changes round completion.
- **Effort:** S (1-2 hours)
- **Evidence:** `src/core/OperationSupport.ts:453`,
  `src/ui/ReviewPanel.ts:2462`, `src/ui/ReviewPanel.ts:2790`.
- **Suggested next action:** Drop the `reason.includes("not found")` checks
  in favour of `matchType === "none"` where every producer already sets it;
  confirm with the existing cut/panel tests.

### CH-2026-12-14-#6 — Date-relative tests run against the real clock

- **Status:** Hypothesis (no failure observed; pattern-matched)
- **Category:** test hardening
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** Seven test files build "today" from `new Date()` without fake
  timers. Planner logic is week- and day-sensitive (weekly hours, six-week
  grid, overdue), so a run just before midnight, on a week boundary or on a
  daylight-saving change may fail or, worse, pass for the wrong reason.
- **Effort:** S-M
- **Evidence:** `src/ui/AuthorPlannerPage.test.ts:16`,
  `src/ui/FillDaysModal.test.ts:18`,
  `src/ui/EditorialProjectPanel.test.ts:133,295`,
  `src/ui/TodayPanel.focus.test.ts`, `src/core/ManuscriptTarget.test.ts`,
  `src/core/EditorialDeliveries.test.ts:11`,
  `src/services/registry/ReviewRegistryNormalization.test.ts`.
- **Suggested next action:** Pin the clock with `vi.useFakeTimers()` /
  `vi.setSystemTime()` in the three planner UI tests first.

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `CH-2026-12-14-#1` already-applied guess | New |
| `CH-2026-12-14-#2` file/function size | Chronic hotspot (06-08, 06-23, 08-18, 09-01, 10-17, now) |
| `CH-2026-12-14-#3` silent swallows | Carried over from CH-2026-09-01-#12, unresolved (2nd cycle; see note) |
| `CH-2026-12-14-#4` stale matcher TODO | New |
| `CH-2026-12-14-#5` "not found" string sniffing | Carried over from CH-2026-09-01-#12, unresolved (2nd cycle) |
| `CH-2026-12-14-#6` real-clock tests | New |
| `src/main.ts` size | Regressed (4,245 → 3,354 by 10-17, now 4,169) — see AD-2026-12-14-#1 |
| NUL byte (CH-2026-09-01-#1) | Stable or improving (still fixed) |
| Mixed-batch accounting (10-17 follow-up) | Previously resolved (2026-10-19 report); not resurfaced |
| Decision rollback (CH-2026-10-17-#1) | Stable or improving (fix and tests in place) |
| Banned DOM/TS patterns | Stable or improving (zero, gates green) |

Notes:

- `#3`, `#5` — the fixed taxonomy has no bucket for "flagged once, never
  fixed, fewer than three cycles." They are not New. They become Chronic
  hotspots if still present next cycle.

---

## Do Nothing / Monitor

- **Exports used only in their own file (186).** Mostly exported types of
  local shapes; no true dead code found. Trigger: an export with zero
  references anywhere, or the count growing past ~250.
- **`styles.css` at 307 KB / 12,508 lines (+39%).** Growth tracks the new
  planner, Today and edit-grid views; `css-audit` finds no producer-less
  classes. Trigger: growth without a matching feature, or the CSS audit
  reporting orphans.
- **`HoverHelp` layout measurement.** `fitWidth` binary-searches width with
  forced layout on each show (`src/ui/primitives/HoverHelp.ts:286-307`).
  Cheap in practice for one box. Trigger: hover lag reported on mobile.
- **i18n partial migration** — 93 keys, 1,171 remaining candidates in 55
  files. Intentional and documented. Trigger: a second catalog being enabled.

---

## Product Doctrine Check

- Author control: OK — backup restore asks for confirmation and states what is replaced (`src/ui/EditorialistSettingTab.ts`, restore flow); no new silent manuscript writes found.
- Local-first: OK — no `fetch`, `requestUrl`, `XMLHttpRequest` or sockets in `src/`.
- Manuscript safety: OK — the reviewed paths change plugin data, not prose.
- Conservative suggestion matching: **Concern — CH-2026-12-14-#1**: ambiguous "already applied" is guessed and auto-accepted.
- Bulk action safety: OK within reviewed paths.
- Contributor transparency: OK, with a caveat tied to #1 — a guessed acceptance probably also shows in the contributor's accepted figures (not verified; counted under #1, not as a separate violation).
- Obsidian-native behavior: OK — 17 commands in one place, no default hotkeys, no plugin name in labels; `detachLeavesOfType` is only a user close action (`src/main.ts:451-453`), not in `onunload`.
- Submission compliance: OK — compliance and QA audits pass.

---

## Escalations to other audits

- → Architecture Drift: `main.ts` regrowth (+815 lines, ~55 new methods) — picked up as AD-2026-12-14-#1. Matching vocabulary behind #1 — AD-2026-12-14-#3.
- → Obsidian Ecosystem: none.
- → Refactor Board (next monthly): `CH-2026-12-14-#2` long toolbar/panel render functions, sixth cycle.

---

## Next cycle

- Run on (date): 2026-12-21
- Specific things to re-check: whether #1 got a decision; #3 and #5 (third cycle makes them Chronic); `main.ts` line count; functions ≥ 80 lines.
- Prompt/template notes: the prompt asks for `main.js` size but `main.js` is not committed and the routine forbids `npm run build`, so this metric cannot be measured as written. The prompt's scope still lists `src/controllers/`, which does not exist.
- If skipping this cadence, why: —
