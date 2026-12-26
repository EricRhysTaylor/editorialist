# Architecture Drift Report — 2026-12-21

**Cadence:** Weekly
**Audited by:** Claude Code (scheduled "Editorialist code audit" routine)
**Branch / commit:** `main` @ `40149cb` (origin/main at audit time)
**Previous report:** `reports/2026-12-14-architecture-drift.md`
**Input reports loaded:** `reports/2026-12-21-codebase-health.md` (escalations), `reports/2026-12-14-codebase-health.md`

---

## Executive summary

The seams held this week, and one improved. Backups and manuscript
reconnection moved out of `main.ts` into their own orchestrators, as last
week's report suggested, and the new Writing Studio bridge arrived as a
separate orchestrator with a narrow host interface rather than as more
`main.ts` methods. `main.ts` still grew slightly (+29 lines) because the Studio
wiring and the review-file attachment lifecycle live there (#1). `core/` still
has eight Obsidian-facing files, now a Chronic hotspot (#2). One behaviour
change needs an owner decision: opening any Editorialist panel now closes
Editorialist tabs the author placed in the main area or a pop-out (#6).

---

## Architecture map snapshot

- `commands/` — one module, `src/commands/Commands.ts`, 17 commands, no `addCommand` elsewhere, no default hotkeys.
- `controllers/` — still absent; controller work is split between `main.ts` and `orchestrators/`.
- `core/` — 8 non-test files import `obsidian` (unchanged). New pure modules: `StudioReview.ts`, `ReviewFile.ts`.
- `models/` — unchanged set of data-shape files.
- `orchestrators/` — 13 classes (was 10): new `BackupOrchestrator`, `ManuscriptReconnectionOrchestrator`, `StudioBridge`.
- `services/` — registry, Editorialism files, projects, backups, reassociation, RT goals, word counting, migration.
- `state/` — `ReviewStore`, `ContributorDirectory` (role handling reworked), debouncers.
- `ui/` — 6 registered views; new primitives `TabList`, `ReviewAttachment`; new `ReviewFileStep`. 18 UI files import the plugin class (unchanged).
- `main.ts` — 4,198 lines (+29); `onload` 201 lines (`src/main.ts:544-744`); exposes `writingStudioV1` for Radial Timeline (`src/main.ts:~1440-1472`).

---

## Findings

### AD-2026-12-21-#1 — `main.ts` stopped growing fast, but new features still wire through it

Next step: for Code cleanup

- **Status:** Confirmed
- **Concerns:** ownership | orchestration
- **Category:** stabilization
- **Severity:** ORANGE (chronic; held from last cycle)
- **Confidence:** High
- **Risk:** Backup save/restore and manuscript reconnection were extracted
  (`c0192f1`, `e3d1fc4`), which is the right direction. But the Studio bridge
  host, the `writingStudioV1` API object, temp-file cleanup at startup and
  panel switching landed in `main.ts`, so the file is net +29 lines
  (4,169 → 4,198; 147 lines out, 176 in). It remains the implicit API for 18 UI
  files.
- **Effort:** L overall; each slice M
- **Evidence:** `git diff --stat f7d16f4 40149cb -- src/main.ts`;
  `src/main.ts:541-547` (attachment lifecycle), `src/main.ts:~1440-1472`
  (Studio host), `src/main.ts:854-877` (`openEditorialistPanel`).
- **Suggested next action:** Next slice: move the Studio host adapter (the
  object passed to `StudioBridge`) beside `StudioBridge` and leave one
  delegate in `main.ts`. Keep extracting one slice per round.
- **Cycles seen:** 4 in this lineage

### AD-2026-12-21-#2 — `core/` still holds eight Obsidian-facing files

Next step: for Code cleanup

- **Already fixed in open PR #45** (approved by Eric on 2026-12-20, not yet merged). This audit missed that PR on 2026-12-21. Code fixes: skip it.

- **Status:** Confirmed
- **Concerns:** boundary
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Unchanged count (8). The new `core/` modules this week
  (`StudioReview.ts`, `ReviewFile.ts`) are pure, so the guideline is being
  followed for new work; the old ones remain.
- **Effort:** S for `VaultFolders.ts`; M for the rest
- **Evidence:** `src/core/{CutArchiveService,ImportEngine,VaultScope,InquiryBriefContext,PendingEditsCollector,PendingEditsSegments,ManuscriptTarget,VaultFolders}.ts`.
- **Suggested next action:** Move `VaultFolders.ts` to `services/` (few callers).
- **Cycles seen:** 3 (06-23, 12-14, now)

### AD-2026-12-21-#3 — "exact" still names two levels of match confidence

Next step: for Code cleanup

- **Status:** Confirmed
- **Concerns:** matching | terminology
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** The doctrine defect this enabled is fixed (unique occurrence now
  required for "already applied", `src/core/MatchEngine.ts:22-43`). Byte-exact
  and quote/dash-normalized hits are still both `matchType: "exact"`; only the
  `reason` differs. Low risk today; it hides confidence from future apply paths.
- **Effort:** S-M
- **Evidence:** `src/core/MatchEngine.ts` (exact and fuzzy branches of
  `resolveTextTarget`, `:440-582`), `src/models/ReviewSuggestion.ts`
  (`MatchType`).
- **Suggested next action:** Add an internal flag (e.g. `normalized: true`) on
  normalized hits without changing any apply behaviour.
- **Cycles seen:** 2

### AD-2026-12-21-#4 — Toolbar Shift/Cmd tracking listens only on the main window

Next step: for Code fixes

- **Already fixed in open PR #45** (approved by Eric on 2026-12-20, not yet merged). This audit missed that PR on 2026-12-21. Code fixes: skip it.

- **Status:** Hypothesis (code read; not tested in a pop-out)
- **Concerns:** cleanup | boundary
- **Category:** stabilization
- **Severity:** YELLOW
- **Confidence:** Medium
- **Risk:** Unchanged. The toolbar is placed in the editor's own document, but
  modifier keys are tracked only on the global `window`, so in a pop-out editor
  holding Shift probably does not switch the toolbar to its Shift actions.
- **Effort:** S
- **Evidence:** `src/ui/toolbar/ToolbarKeyTracker.ts:63-95`,
  `src/orchestrators/ToolbarOverlayController.ts:86`.
- **Suggested next action:** Verify in a pop-out; if confirmed, listen on every
  window as hover help does.
- **Cycles seen:** 2

### AD-2026-12-21-#5 — Round, batch and pass name the same thing; panel names disagree

Next step: for Code fixes

- **Decision (Eric, 2026-12-24):** "pass" is one person's (or one AI's) go-through
  and what the author replies to; "round" is one stretch of revision until it is
  archived, and can hold several passes; "batch" is retired from author-facing
  text ("feedback" where no person is involved). "End current round" is
  described by what it does (clears the current feedback from the scenes and
  keeps the decisions). Command names drop "panel". Command ids stay the same.
  Wiki pages change too and need Eric's yes before publishing.
- **Fixed by PR #52** (merged 2026-12-25). Author-facing text says pass and round as decided, "batch" is gone from it, and the commands read "Clear feedback from scenes", "Open editorialisms" and "Open pending edits". Code fixes: skip it.

- **Status:** Confirmed
- **Concerns:** terminology | command
- **Category:** cleanup
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** Unchanged. Authors read "round", "batch" and "pass" for overlapping
  ideas, and command names are uneven ("Open line edits" vs "Open editorialism
  panel" vs "Open pending edits panel"). This week added "Studio pass" and
  "delivery" to the mix in the Editorialism panel.
- **Effort:** S to decide; no mass rename
- **Evidence:** `src/i18n/locales/en.ts` (`commands.*`),
  `src/commands/Commands.ts:5-8`, `src/ui/EditorialismPanel.ts:183-205`.
- **Suggested next action:** Eric picks the canonical author-facing word and
  whether command names keep "panel". Author-facing wording, so it needs him.
- **Cycles seen:** 2

### AD-2026-12-21-#6 — Opening any Editorialist panel closes Editorialist tabs outside the side docks

Next step: for Code fixes

- **Fixed by PR #52** (merged 2026-12-25). Opening a panel closes only extra copies in the sidebars; tabs in the main area or a pop-out stay open. Code fixes: skip it.

- **Decision (Eric, 2026-12-24):** yes, leave Editorialist tabs in the main
  area or a pop-out window alone. Only extra copies in the side docks are
  closed when a panel opens.

- **Status:** Confirmed (code read end to end; intentional per 9c205e2)
- **Concerns:** ownership | orchestration
- **Category:** no action (owner decision)
- **Severity:** YELLOW
- **Confidence:** High
- **Risk:** `openEditorialistPanel` now keeps only a leaf in the right or left
  dock and detaches every other Today, line edits, Editorialism, pending edits
  or plan leaf, including ones the author dragged into the main area or a
  pop-out window. Before, the first existing leaf was reused wherever it was.
  An author who keeps the planner as a main tab loses that tab whenever any
  Editorialist panel opens. No data is lost.
- **Effort:** S either way
- **Evidence:** `src/main.ts:854-877`; commit 9c205e2 ("Reuse a dock on either
  side. Default to the right for new panels and restored editor tabs.").
- **Suggested next action:** Eric decides whether Editorialist tabs in the main
  area or a pop-out should be left alone (only dock duplicates detached). This
  changes how the workspace behaves, so it is a design choice.
- **Cycles seen:** 1

---

## Historical Context

| Finding / Theme | Classification |
|---|---|
| `AD-2026-12-21-#1` `main.ts` hub | Chronic hotspot (growth slowed; two slices extracted) |
| `AD-2026-12-21-#2` `core/` Obsidian imports | Chronic hotspot (06-23, 12-14, now; count flat at 8) |
| `AD-2026-12-21-#3` "exact" covers two confidence levels | Stable or improving (the defect it caused is fixed) |
| `AD-2026-12-21-#4` main-window-only key tracking | Carried over, unresolved (2nd cycle) |
| `AD-2026-12-21-#5` round/batch/pass terminology | Carried over, unresolved (2nd cycle) |
| `AD-2026-12-21-#6` panel switching detaches tabs | New |
| Commands, decision rollback, hover help (AD-2026-12-14-#6) | Stable or improving (still GREEN; see Monitor) |

Notes:

- `#4`, `#5` — no taxonomy bucket for "flagged, not fixed, under three cycles."
  They become Chronic hotspots next cycle if unchanged.

---

## Cross-cycle patterns

| ID | Title | Cycles seen | Current severity | Escalate? |
|---|---|---:|---|---|
| `AD-2026-12-21-#1` | `main.ts` feature hub | 4 | ORANGE | Already with Refactor Board |
| `AD-2026-12-21-#2` | `core/` holds vault-facing code | 3 | YELLOW | Yes — Refactor Board, low priority |
| `AD-2026-12-21-#4` | Pop-out key tracking | 2 | YELLOW | No |
| `AD-2026-12-21-#5` | Terminology | 2 | YELLOW | No (owner decision) |

---

## Do Nothing / Monitor

- **Healthy patterns (GREEN).** All 17 commands registered in one place; every
  decision path still goes through the review state machine; the new
  `StudioBridge` has a narrow host interface, refuses ambiguous recovery (a
  mark found in two Editorialisms) and rechecks the book before each write;
  review-file temp files use `mkdtemp`, mode 0600 and are disposed on modal
  close, pagehide and unload; `TabList` and `HoverHelp` remove their listeners.
  Trigger: any of these patterns being bypassed in new work.
- **Writing Studio as a second import entry point.** It goes through the same
  `ImportEngine.importBatch` as clipboard and file imports, with a stricter
  verification step in front. Not a duplicated orchestrator. Trigger: Studio
  getting its own write path.
- **Planner state outside `state/`.** No divergent cache found. Trigger: two
  views disagreeing on the same plan after an edit.

---

## Product Doctrine Check

- Author control: OK — Studio sends are started by the author; unschedule keeps the session's work.
- Local-first: OK — no network code; Studio talks in-process through Radial Timeline's plugin API.
- Manuscript safety: OK — Studio writes only review blocks, after exact matching, with rollback.
- Conservative suggestion matching: OK — "already applied" now requires a unique occurrence; Studio requires an exact match in the declared scene.
- Bulk action safety: OK.
- Contributor transparency: OK — Studio authorship is verified independently of directory roles.
- Obsidian-native behavior: OK — `detachLeavesOfType` not in `onunload`; leaves detached only on explicit open (see #6 for the design question).
- Submission compliance: OK — `npm run check` passes.

---

## Escalations to Refactor Board

- `AD-2026-12-21-#1` — keep extracting one `main.ts` slice per round; Studio host adapter next.
- `AD-2026-12-21-#2` — third cycle; move `VaultFolders.ts` and stop new vault helpers in `core/`.

---

## Next cycle

- Run on (date): 2026-12-28
- Specific seams to re-check: `main.ts` size; `core/` obsidian-import count; pop-out toolbar Shift behaviour; Eric's answers on #5 and #6.
- Prompt/template notes: the prompt's scope still lists `src/controllers/`, which does not exist; consider removing it.
- If skipping this cadence, why: —
