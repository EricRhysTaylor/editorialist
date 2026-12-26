# Codebase Health Report — 2026-12-21

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `40149cb` (origin/main at audit time)
**Build status at audit time:** `npm run check` pass (typecheck, lint, stylelint, css-audit, qa-audit, compliance, i18n coverage) · `npm test` pass — 169 files / 2,022 tests. `npm run build` not run (forbidden for audits), so `main.js` size was not measured.
**Previous report:** `reports/2026-12-14-codebase-health.md`

---

## Executive summary

A good week. 70 commits (53 touching product code) landed, including release
3.8.0, the Writing Studio bridge, review-file attachments for Revision notes,
Word reply pairing, the settings tab list and unscheduling sessions. All gates
are green and the suite grew from 1,827 to 2,022 tests. Last week's doctrine
defect (CH-2026-12-14-#1, "already applied" guessed from a phrase found
anywhere) is fixed with tests, as are the stale matcher TODO and the three
planner UI clock tests. Three small new bugs were found in the new code (#3, #4,
#5); none changes or loses manuscript text. Two older items are now Chronic
(#1, #2) after three cycles unfixed.

---

## Top metrics

| Metric | This cycle | Prev cycle | Δ |
|---|---:|---:|---:|
| Non-test source files | 186 | 177 | +9 |
| Largest TS file (lines) | 4,198 (`src/main.ts`) | 4,169 (`src/main.ts`) | +29 |
| `src/main.ts` (lines) | 4,198 | 4,169 | +0.7% |
| `styles.css` (lines) | 12,671 | 12,508 | +1.3% |
| Files > 600 lines | 19 | 18 | +1 |
| Functions ≥ 80 lines (AST) | 62 | 59 | +3 |
| Dead exports (zero references) | 0 (not re-swept in full; none surfaced) | 0 | — |
| Unused CSS classes | 0 (css-audit pass) | 0 | — |
| `// TODO` / `// FIXME` count | 1 | 2 | −1 |
| `// SAFE:` exceptions (non-test) | 10 | 8 | +2 |
| `main.js` size (KB) | not measured (build not run) | not measured | — |
| `styles.css` size (KB) | 308 | 307 | +0.3% |
| Tests | 2,022 / 169 files | 1,827 / 155 files | +195 |
| i18n keys / remaining candidates | 102 / 1,152 | 93 / 1,171 | +9 / −19 |

### Ten largest production TypeScript files

| Lines | File | Δ vs 12-14 |
|---:|---|---:|
| 4,198 | `src/main.ts` | +29 |
| 2,812 | `src/ui/ReviewPanel.ts` | −11 |
| 1,806 | `src/ui/EditorialistModal.ts` | +101 |
| 1,759 | `src/ui/EditorialistSettingTab.ts` | −111 |
| 1,438 | `src/services/ReviewRegistryService.ts` | +22 |
| 1,210 | `src/core/ImportEngine.ts` | +6 |
| 890 | `src/ui/RevisionPlanPanel.ts` | +49 |
| 871 | `src/ui/panels/ReviewPanelIdleSections.ts` | 0 |
| 821 | `src/ui/EditorialProjectPanel.ts` | +6 |
| 798 | `src/ui/Toolbar.ts` | −10 |

### Longest functions (top 8)

| Lines | Location |
|---:|---|
| 401 | `src/ui/Toolbar.ts:117-517` `createReviewToolbarElement` (was 421) |
| 263 | `src/ui/ReviewPanel.ts:242-504` `render` |
| 222 | `src/core/ContributorBrandMarks.ts:117-338` (SVG data; exempt in spirit) |
| 201 | `src/main.ts:544-744` `onload` |
| 180 | `src/core/word/WordTrackedChanges.ts:218-397` `convertWordTrackedChanges` (was 166) |
| 173 | `src/core/planning/AutoSchedule.ts:71-243` `draftSchedule` |
| 161 | `src/ui/EditorialistSettingTab.ts:830-990` `renderInventorySection` |
| 151 | `src/services/registry/SweepRegistryManager.ts:224-374` `buildFromSceneInventory` |

### Banned-pattern sweep (complements the gates)

`console.log` 0 · `innerHTML`/`outerHTML`/`insertAdjacentHTML` 0 · inline
`style.foo =` 0 · hex colors outside `ContributorBrandMarks.ts` 0 ·
`@ts-ignore` 0 · `@ts-expect-error` 1 (`src/main.ts:2949`, explained on the
same line) · untyped `any` 0 · `.only`/`.skip` in tests 0 · snapshot tests 0 ·
network calls (`fetch`, `requestUrl`, `XMLHttpRequest`, `WebSocket`) 0. No gate
gaps found.

---

## Findings

### CH-2026-12-21-#1 — Clipboard import still hides real failures as "nothing to import"

Next step: for Code fixes

- **Already fixed in open PR #45** (approved by Eric on 2026-12-20, not yet merged). This audit missed that PR on 2026-12-21. Code fixes: skip it.

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Third cycle (CH-2026-09-01-#12, CH-2026-12-14-#3). Any throw inside
  `loadClipboardReviewBatch` — a parser crash, an `inspectBatch` error, a failed
  contributor-profile save — becomes `null`, so an author with a real review on
  the clipboard sees no import card and no reason. The other two sites hide a
  corrupt Radial Timeline data file and a failed note read.
- **Effort:** S (1-2 hours)
- **Evidence:** `src/orchestrators/ReviewBatchProcessor.ts:129-162` (outer
  `catch { return null; }`), `src/core/VaultScope.ts:238-243`,
  `src/core/InquiryBriefContext.ts:74-76`.
- **Suggested next action:** Keep `null` for the expected empty/template cases;
  `console.error` unexpected throws in the clipboard path and `console.warn` in
  the other two. Logging only — a new on-screen Notice would be new wording and
  is out of scope for this fix.

### CH-2026-12-21-#2 — "Not found" still decided by reading English message text

Next step: for Code cleanup

- **Already fixed in open PR #45** (approved by Eric on 2026-12-20, not yet merged). This audit missed that PR on 2026-12-21. Code fixes: skip it.

- **Status:** Confirmed
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Third cycle (CH-2026-09-01-#12, CH-2026-12-14-#5). Whether a cut
  counts as done and the tone a card shows depend on the reason text containing
  "not found". Rewording a reason during the i18n migration would silently change
  round completion.
- **Effort:** S (1-2 hours)
- **Evidence:** `src/core/OperationSupport.ts:453`, `src/ui/ReviewPanel.ts:2451`,
  `src/ui/ReviewPanel.ts:2779`.
- **Suggested next action:** Rely on `matchType === "none"`, which every
  producer already sets; confirm with the existing cut and panel tests.

### CH-2026-12-21-#3 — Preparing a scene fails when a code fence closes with more backticks than it opened

Next step: for Code fixes

- **Status:** Confirmed (regex read; behaviour follows directly)
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium-High
- **Risk:** The review-file builder removes fenced blocks only when the closing
  fence has exactly the same length as the opening one. Markdown (and Obsidian)
  also accept a longer closing fence. A scene with ```` opened and ````` closed
  keeps its fence, the leftover check then throws "Check the review block or code
  fence before preparing this scene", and the author cannot attach that scene.
  No text is lost.
- **Effort:** S
- **Evidence:** `src/core/ReviewFile.ts:37` (`^ *\1[ \t]*$` back-reference),
  `src/core/ReviewFile.ts:42-44` (throw).
- **Suggested next action:** Accept a closing fence of the same character that
  is at least as long as the opener (CommonMark rule); add a test with a longer
  closer.

### CH-2026-12-21-#4 — A rejected Writing Studio send still saves the sender's contributor profile

Next step: for Code fixes

- **Fixed by PR #52** (merged 2026-12-25). A Studio send that is refused, cancelled, or fails before its edits are in the scenes no longer leaves its sender in the contributor directory. Code fixes: skip it.

- **Status:** Confirmed (code path read end to end)
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** The Studio bridge inspects the edit batch, which saves contributor
  profiles, before `verifyStudioBatch` checks the batch. A send that then fails
  verification still leaves a new or updated contributor under the Studio
  author's name in plugin data. No note is changed. Contributor lists can gain
  an entry for a send that never arrived.
- **Effort:** S
- **Evidence:** `src/orchestrators/StudioBridge.ts:113-114`,
  `src/orchestrators/ReviewBatchProcessor.ts:410-416`
  (`inspectReviewBatch` → `persistContributorProfilesIfNeeded`).
- **Suggested next action:** For the Studio path, inspect without persisting
  and save profiles only after verification passes (or at import). Add a test
  where verification fails and the directory is unchanged.

### CH-2026-12-21-#5 — Partly clearing a session's date can drop its "keep this date" lock

Next step: for Code fixes

- **Status:** Hypothesis (code read; browser behaviour not probed)
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Low-Medium
- **Risk:** Since the "unschedule" change (cb17201), any empty date value both
  unschedules the session and deletes its lock. The Day field commits on
  `change`, and Chromium date inputs report an empty value while a segment is
  being retyped. An author editing a locked session's date mid-way can lose the
  lock; after they retype the date the lock stays off, so the next Auto-plan or
  Fill my days may move it.
- **Effort:** S
- **Evidence:** `src/ui/RevisionPlanPanel.ts:788-798` (`renderSessionDate`),
  `src/ui/RevisionPlanPanel.ts:374-381` (`input` commits on `change`).
- **Suggested next action:** Confirm in Obsidian first. If confirmed, drop the
  lock only from the Unschedule button; a cleared Day field should leave the
  lock alone (as it did before cb17201).

### CH-2026-12-21-#6 — Size and long functions keep creeping up

Next step: for Code cleanup

- **Status:** Confirmed (measurements)
- **Category:** no action (monitor)
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Functions ≥ 80 lines 59 → 62; files over 600 lines 18 → 19.
  `convertWordTrackedChanges` grew 166 → 180 with Word reply pairing;
  `EditorialistModal.ts` +101. Bright spots: the toolbar builder shrank 421 →
  401 and the settings tab lost 111 lines to the new tab list.
- **Effort:** No change now
- **Evidence:** tables above.
- **Suggested next action:** None this week beyond not growing the top three.
  Already with the Refactor Board.

### CH-2026-12-21-#7 — Four tests still read the real clock

Next step: for Code cleanup

- **Status:** Hypothesis (no failure observed)
- **Category:** test hardening
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** The three planner UI tests are now pinned (70c87493). Remaining:
  `src/ui/TodayPanel.focus.test.ts:112`, `src/core/ManuscriptTarget.test.ts`,
  `src/core/EditorialDeliveries.test.ts`,
  `src/services/registry/ReviewRegistryNormalization.test.ts` build dates from
  `new Date()`/`Date.now()` without fake timers.
- **Effort:** S
- **Evidence:** as cited.
- **Suggested next action:** Pin the clock with `vi.setSystemTime()` in these
  four.

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `CH-2026-12-21-#1` silent swallows | Chronic hotspot (09-01, 12-14, now) |
| `CH-2026-12-21-#2` "not found" sniffing | Chronic hotspot (09-01, 12-14, now) |
| `CH-2026-12-21-#3` fence length in review file | New |
| `CH-2026-12-21-#4` Studio profile saved before verify | New |
| `CH-2026-12-21-#5` date clear drops lock | New |
| `CH-2026-12-21-#6` file/function size | Chronic hotspot (seventh cycle) |
| `CH-2026-12-21-#7` real-clock tests | Stable or improving (3 of 7 files pinned) |
| `CH-2026-12-14-#1` guessed "already applied" | Stable or improving — fixed in c64c2af with tests; unique match now required |
| `CH-2026-12-14-#4` stale matcher TODO | Stable or improving — removed in 2620e9f |
| Banned DOM/TS patterns | Stable or improving (zero, gates green) |

---

## Do Nothing / Monitor

- **Clipboard card with no ready note group.** For an unmatched batch that names
  no scene, the card skips the "Import anyway" preview when no note group is
  ready (`src/core/review/ClipboardImportDecision.ts:57-64`); if a note becomes
  active before the click, the block is appended there without the warning. A
  test pins this as intended and it needs the active note to change in between.
  Trigger: an author report of an unexpected import into the wrong note.
- **Writing Studio send writes review blocks into scene notes** without an
  Editorialist-side preview. It is started by the author's Send in Writing
  Studio, requires every item to match exactly in its declared scene, rolls
  back on partial failure, and never replaces an existing Editorialism file.
  Trigger: any relaxation of that exact-match check.
- **Hardcoded English in newly touched panels** (`EditorialismPanel.ts`,
  `EditorialProjectPanel.ts`, `EditorialDeliveriesModal.ts`). Those files were
  never migrated; the i18n migration is partial by design. Trigger: a second
  catalog being enabled.
- **`styles.css` at 308 KB.** Growth was flat this week. Trigger: growth
  without a matching feature.

---

## Product Doctrine Check

- Author control: OK — unschedule keeps work; Studio sends are author-initiated. See #5 for a possible lost date lock (plan data, not manuscript).
- Local-first: OK — no network code in `src/`; review-file attachments go to a private OS temp folder, never the vault.
- Manuscript safety: OK — the only new note writes (Studio send) append review blocks after exact matching and roll back on failure.
- Conservative suggestion matching: OK — last week's concern is fixed; "already applied" now needs a unique occurrence.
- Bulk action safety: OK.
- Contributor transparency: OK — Studio authorship and Word reply pairing keep provenance; #4 is a stray profile, not lost provenance.
- Obsidian-native behavior: OK — 17 commands in one place, no default hotkeys; new listeners (tab list, hover help) are removed on hide/unload.
- Submission compliance: OK — `npm run check` passes.

---

## Escalations to other audits

- → Architecture Drift: `main.ts` size and the new Studio wiring — AD-2026-12-21-#1.
- → Obsidian Ecosystem: none.
- → Refactor Board (next monthly): `CH-2026-12-21-#6` long toolbar/panel render functions, seventh cycle.

---

## Next cycle

- Run on (date): 2026-12-28
- Specific things to re-check: whether #1 and #2 are finally fixed; #3-#5 fixes; functions ≥ 80 lines.
- Prompt/template notes: the prompt still asks for `main.js` size, which cannot be measured without `npm run build` (forbidden for audits), and still lists `src/controllers/`, which does not exist.
- If skipping this cadence, why: —
