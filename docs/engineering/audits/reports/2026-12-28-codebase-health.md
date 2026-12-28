# Codebase Health Report — 2026-12-28

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `f18ba5c` (origin/main at audit time)
**Build status at audit time:** `npm run check` pass (typecheck, lint, stylelint, css-audit, qa-audit, compliance, i18n coverage) · `npm test` pass — 178 files / 5,915 tests (2 skipped by `it.runIf` on purpose). `npm run build` not run (forbidden for audits), so `main.js` size was not measured.
**Previous report:** `reports/2026-12-21-codebase-health.md`

---

## Executive summary

The busiest week yet: 205 commits (166 touching product code, +11,106 / −1,836
lines across 121 files), with releases 3.9.0 and 3.10.0, separate review files
stored outside scenes, a backed-up migration that moves reviews out of scenes,
accepted-edit records, and the read-only duplicate check. All gates are green.
Three of last week's bugs are fixed on main (#3 fence length, #4 Studio
profile, #5 date lock). The two chronic items (#1 silent swallows, #2 "not
found" text) are still on main because PR #45 is still unmerged after a week.
New this week: a stray file in a review folder hides the whole review (#5), a
scene with no ID can lose its separate review after a rename (#6), and the new
migration text says "batch", which Eric retired on 2026-12-24 (#4). No finding
changes or loses manuscript text.

---

## Top metrics

| Metric | This cycle | Prev cycle | Δ |
|---|---:|---:|---:|
| Non-test source files | 198 | 186 | +12 |
| Largest TS file (lines) | 4,634 (`src/main.ts`) | 4,198 (`src/main.ts`) | +436 |
| `src/main.ts` (lines) | 4,634 | 4,198 | +10.4% |
| `styles.css` (lines) | 12,147 | 12,671 | −4.1% |
| Files > 600 lines | 21 | 19 | +2 |
| Functions ≥ 80 lines (AST) | 67 | 62 | +5 |
| Dead exports (zero references) | 0 (not re-swept in full; none surfaced) | 0 | — |
| Unused CSS classes | 0 (css-audit pass) | 0 | — |
| `// TODO` / `// FIXME` count | 1 | 1 | 0 |
| `// SAFE:` exceptions (non-test) | 11 | 10 | +1 |
| `main.js` size (KB) | not measured (build not run) | not measured | — |
| `styles.css` size (KB) | 292 | 308 | −5.2% |
| Tests | 5,915 / 178 files | 2,022 / 169 files | +3,893 (3,235 are generated cases in `ReviewFile.test.ts`) |
| i18n keys / remaining candidates | 104 / 1,194 | 102 / 1,152 | +2 / +42 |

### Ten largest production TypeScript files

| Lines | File | Δ vs 12-21 |
|---:|---|---:|
| 4,634 | `src/main.ts` | +436 |
| 2,521 | `src/ui/ReviewPanel.ts` | −291 |
| 1,834 | `src/ui/EditorialistModal.ts` | +28 |
| 1,765 | `src/ui/EditorialistSettingTab.ts` | +6 |
| 1,759 | `src/services/ReviewRegistryService.ts` | +321 |
| 1,269 | `src/core/ImportEngine.ts` | +59 |
| 954 | `src/ui/RevisionPlanPanel.ts` | +64 |
| 869 | `src/ui/panels/ReviewPanelIdleSections.ts` | −2 |
| 821 | `src/ui/EditorialProjectPanel.ts` | 0 |
| 808 | `src/ui/Toolbar.ts` | +10 |

New over 600 lines: `src/services/ExternalReviewStore.ts` (639),
`src/services/ReviewMigration.ts` (609).

### Longest functions (top 8)

| Lines | Location |
|---:|---|
| 402 | `src/ui/Toolbar.ts:117-518` `createReviewToolbarElement` (was 401) |
| 382 | `src/main.ts:575-956` `onload` (was 201) |
| 281 | `src/ui/ReviewPanel.ts:258-538` `render` (was 263) |
| 222 | `src/core/ContributorBrandMarks.ts:117-338` (SVG data; exempt in spirit) |
| 188 | `src/core/ProseScanner.ts:103-290` `scan` (new) |
| 184 | `src/core/word/WordTrackedChanges.ts:222-405` `convertWordTrackedChanges` (was 180) |
| 175 | `src/orchestrators/StudioBridge.ts:61-235` `createStudioBridge` |
| 173 | `src/core/planning/AutoSchedule.ts:71-243` `draftSchedule` |

### Banned-pattern sweep (complements the gates)

`console.log` 0 · `innerHTML`/`outerHTML`/`insertAdjacentHTML` 0 · inline
`style.foo =` 0 · hex colors outside `ContributorBrandMarks.ts` 0 ·
`@ts-ignore` 0 · `@ts-expect-error` 1 (`src/main.ts:3362`, explained on the
same line) · untyped `any` 0 · `.only`/`.skip` in tests 0 (two `it.runIf`
cases in `src/main.clearFeedback.test.ts:170`, deliberate) · snapshot tests 0 ·
network calls (`fetch`, `requestUrl`, `XMLHttpRequest`, `WebSocket`) 0. No gate
gaps found.

---

## Findings

### CH-2026-12-28-#1 — Silent swallows: last week's three still on main, three new ones added

Next step: for Code fixes

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Fourth cycle. PR #45 (approved 2026-12-20) fixes the old three but is
  still open, so main still turns a clipboard parser crash into "nothing to
  import". This week's review-file work added three more bare swallows: the
  archive/restore action shows a generic Notice and drops the error, a failed
  import rollback is reported only as "kept-changed", and leftover attachment
  cleanup ignores every failure. When an author reports "Check the Reviews
  folder and sync", there is nothing in the console to say why.
- **Effort:** S (1-2 hours)
- **Evidence:** old: `src/orchestrators/ReviewBatchProcessor.ts:~134` and
  `:~170`, `src/core/VaultScope.ts:253`, `src/core/InquiryBriefContext.ts:74`;
  new: `src/main.ts:742-744`, `src/main.ts:578`, `src/core/ImportEngine.ts:115`.
- **Suggested next action:** Merge or rebase PR #45. Add `console.error` (or
  `console.warn` for the attachment cleanup) to the three new sites. Logging
  only; keep the existing Notices unchanged.

### CH-2026-12-28-#2 — "Not found" still decided by reading English message text

Next step: for Code cleanup

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Fourth cycle; fixed in open PR #45, not yet on main. Whether a cut
  counts as done, and a card's tone, still depend on the reason text containing
  "not found".
- **Effort:** S
- **Evidence:** `src/core/OperationSupport.ts:453`, `src/ui/ReviewPanel.ts:2200`.
- **Suggested next action:** Land PR #45 (rebase on 3.10.0 first; `ReviewPanel.ts`
  moved by ~290 lines).

### CH-2026-12-28-#3 — `main.ts` +10% and `onload` nearly doubled

Next step: for Code cleanup

- **Status:** Confirmed (measurements)
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** `main.ts` 4,198 → 4,634 (+577 / −141). `onload` 201 → 382 lines,
  because the whole separate-review setup (store, file watching, reload timer,
  both migration and archive commands with their dialogs) is a 156-line inner
  function at `src/main.ts:599-754`. Functions ≥ 80 lines 62 → 67; files over
  600 lines 19 → 21. Bright spots: `ReviewPanel.ts` −291 and `styles.css`
  −524 lines.
- **Effort:** M
- **Evidence:** tables above; architecture side in AD-2026-12-28-#1.
- **Suggested next action:** Move `startReviewFiles` into an orchestrator
  beside `ExternalReviewStore`, leaving one call in `onload`.

### CH-2026-12-28-#4 — New migration text says "review batches", which was retired from author-facing text

Next step: for Code fixes

- **Status:** Confirmed
- **Category:** doctrine correction (terminology decision, not a Product Doctrine pillar)
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Eric decided on 2026-12-24 that "batch" leaves author-facing text
  (AD-2026-12-21-#5), and PR #52 removed it. The new command "Move review
  batches out of scenes", its confirmation title, its "No imported review
  batches to move in this book" Notice and the wiki step that names the
  command reintroduce it two days later.
- **Effort:** S
- **Evidence:** `src/i18n/locales/en.ts:16`, `src/main.ts:666`,
  `src/main.ts:670`, `wiki/Importing-Reviews.md:18`.
- **Suggested next action:** Replace "review batches" with "reviews" in the
  command name, title and Notice, per the 2026-12-24 decision; keep the command
  id `move-reviews-out-of-scenes`. Update the wiki line to match; publishing the
  wiki still needs Eric's yes.

### CH-2026-12-28-#5 — One stray file in a review's folder hides that whole review

Next step: Needs Eric

- **Status:** Confirmed (traced)
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium (that it is unintended)
- **Risk:** Any file beside `review.json` other than the events folder — a sync
  service's conflict copy, for example — is counted as a problem, and the review
  is then read as unavailable. Its feedback disappears from every scene and its
  sweeps are cleared until the author deletes the stray file. The Notice says
  "Some review files could not be opened…" but not which file. The code
  comment says such a file is "reported, never merged", which reads as if the
  review should stay usable. Hiding the review may be the deliberate safe
  choice when a conflict copy hints the review diverged; that is a design call.
- **Effort:** S
- **Evidence:** `src/services/ExternalReviewStore.ts:472-495` (`beforeEvents`
  taken before the stray-file loop at `:479-482`, then `problems.length ===
  beforeEvents` at `:495`); `src/main.ts:607` (`clearUnavailableSweeps`).
- **Suggested next action:** Eric decides: keep hiding the review (and name the
  stray file in the Notice), or keep the review usable and only report the
  stray file. Either changes behaviour or author-facing text.

### CH-2026-12-28-#6 — A scene without a scene ID can lose its separate review after a rename

Next step: for Code fixes

- **Status:** Hypothesis (traced; not reproduced)
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** Imports allow a scene with no frontmatter ID into a separate review.
  Such a scene is matched only by exact path. Renames are recorded only for
  reviews that are currently readable, so a rename made while the review is
  unavailable (sync still arriving, see #5) or while the plugin is off is never
  recorded. When the review becomes readable again, its feedback no longer shows
  in the renamed scene, with no notice. The review files are intact.
- **Effort:** S-M
- **Evidence:** `src/core/ImportEngine.ts:99-104`,
  `src/services/ExternalReviewStore.ts:316` (`recordRename` walks `records`
  only), `src/services/ExternalReviewStore.ts:517-521` (`belongsTo`).
- **Suggested next action:** Add a test: ID-less scene, review unavailable,
  rename, review restored. If it fails, record renames against unavailable
  reviews too, or report an ID-less scene whose review can no longer find it.

### CH-2026-12-28-#7 — Four tests still read the real clock

Next step: for Code cleanup

- **Status:** Hypothesis (no failure observed)
- **Category:** test hardening
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** Unchanged on main. Open PR #75 pins two of the four
  (`TodayPanel.focus.test.ts`, `EditorialDeliveries.test.ts`).
- **Effort:** S
- **Evidence:** `src/ui/TodayPanel.focus.test.ts`, `src/core/ManuscriptTarget.test.ts`,
  `src/core/EditorialDeliveries.test.ts`,
  `src/services/registry/ReviewRegistryNormalization.test.ts`.
- **Suggested next action:** Land PR #75 and pin the other two with
  `vi.setSystemTime()`.

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `CH-2026-12-28-#1` silent swallows | Chronic hotspot (09-01, 12-14, 12-21, now; three new sites) |
| `CH-2026-12-28-#2` "not found" sniffing | Chronic hotspot (fourth cycle; fix waiting in PR #45) |
| `CH-2026-12-28-#3` file/function size | Chronic hotspot (eighth cycle; worse this week) |
| `CH-2026-12-28-#4` "batch" back in author text | Previously resolved, resurfaced (AD-2026-12-21-#5, fixed by PR #52) |
| `CH-2026-12-28-#5` stray file hides review | New |
| `CH-2026-12-28-#6` ID-less scene rename | New |
| `CH-2026-12-28-#7` real-clock tests | Stable or improving (fix for two in PR #75) |
| `CH-2026-12-21-#3` fence length in review file | Stable or improving — fixed; a longer closing fence now closes (`src/core/ProseScanner.ts:127`) |
| `CH-2026-12-21-#4` Studio profile saved before verify | Stable or improving — fixed by PR #52 |
| `CH-2026-12-21-#5` date clear drops lock | Stable or improving — fixed; a half-typed date is restored on leaving the field (`src/ui/RevisionPlanPanel.ts:845-852`) |
| Banned DOM/TS patterns | Stable or improving (zero, gates green) |

---

## Do Nothing / Monitor

- **Migration backups hold full scene text, private comments included,** in a
  vault folder that syncs. The confirmation dialog says so and the migration
  only runs after "Back up and move reviews". Trigger: backups written without
  that dialog, or outside the stated folder.
- **Generated test cases.** `ReviewFile.test.ts` produces 3,235 cases, so the
  test count is no longer a useful trend number. Track test files instead.
  Trigger: suite time above ~30 s (now 14.7 s).
- **`styles.css` shrank 16 KB** with the instrument-panel line edits. Trigger:
  growth without a matching feature.
- **i18n candidates rose 1,152 → 1,194** with new hardcoded English in the
  review-file dialogs. Partial migration by design. Trigger: a second catalog.

---

## Product Doctrine Check

- Author control: OK — moving reviews out of scenes and archive/restore run only from explicit commands with confirmation.
- Local-first: OK — no network code in `src/`; review files live in the vault under Editorialist/Reviews.
- Manuscript safety: OK — migration writes scenes only after confirmation and a backup, and its rollback restores only scenes still at their before or after text (`src/services/ReviewMigration.ts:449-482`). #5 and #6 hide feedback, never manuscript text.
- Conservative suggestion matching: OK — see AD-2026-12-28-#5 for the new accepted-edit locator.
- Bulk action safety: OK — the multi-scene migration has a confirmation naming the book and scene count.
- Contributor transparency: OK.
- Obsidian-native behavior: OK — 19 commands in one place, no default hotkeys; new vault listeners use `registerEvent`. See AD-2026-12-28-#6 for one timer that can outlive unload.
- Submission compliance: OK — `npm run check` passes.

---

## Escalations to other audits

- → Architecture Drift: `onload` absorbing the separate-review setup — AD-2026-12-28-#1.
  Next step: for Code cleanup
- → Obsidian Ecosystem: none.
- → Refactor Board (next monthly): `CH-2026-12-28-#3` long toolbar/panel/onload functions, eighth cycle.
  Next step: for Code cleanup

---

## Next cycle

- Run on (date): 2027-01-04
- Specific things to re-check: whether PR #45 and #75 landed; #4 wording; Eric's answer on #5; #6 test; `onload` length.
- Prompt/template notes: the prompt still asks for `main.js` size, which cannot be measured without `npm run build` (forbidden for audits), and still lists `src/controllers/`, which does not exist. Test counts are now dominated by generated cases; consider tracking test files.
- If skipping this cadence, why: —
