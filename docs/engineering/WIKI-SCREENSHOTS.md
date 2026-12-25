# Wiki screenshots

## Rounded corners on every screenshot

Every screenshot published in the wiki or in release notes gets rounded
corners of 12 CSS pixels, which is 24 image pixels at the usual 2x capture (Eric,
October 27, 2026). Round the final crop once, after it has been inspected:

```bash
node scripts/round-screenshot.mjs wiki/images/<file>.png
```

GitHub strips styles from markdown, so the radius has to be built into the
image. The script makes the corners transparent, so they read correctly on
light and dark pages. It keeps the color profile and every pixel outside the
corners, and leaves a file that is already rounded alone. Pass
`--radius <px>` (in image pixels) only for an image captured at another
scale, so the corners still display at 12 CSS pixels.

## A crop at a panel's edge uses the panel's own corners

Eric, December 11, 2026: a picture's corner is cut on the same curve the app
draws. The 12-pixel rounding above is for a crop inside a view. When the crop
is a whole panel, card, menu or modal, its edge has its own CSS radius, often
with a border line along it. A picture rounded at a different radius shows a
sliver of background, or a border line that stops short, in each corner.

Take those pictures with the shared capture command, which reads the
element's own radius from the CSS:

```bash
node "Video/tools/capture/cdp.mjs" <port> releaseshot "<selector>" wiki/images/<file>.png
```

It writes PNG, or lossless WebP for a `.webp` name. For part of a view, give a
rectangle in CSS pixels (`"x,y,w,h"`) and it rounds at 12 CSS pixels, as
`round-screenshot.mjs` does. Pages that show these pictures (GitHub, Community's
What's new, the docs site) draw no border around them. The full rule is in
Radial Timeline's `docs/engineering/standards/release-notes-guide.md`,
"Rounded corners".

## September 25, 2026

Captured from Editorialist 1.3.5, source commit `6be956a`, running in Obsidian 1.13.7. These are real UI captures, not reconstructed mockups.

A separate Visual QA vault holds a copy of the Pride & Prejudice sample manuscript. Morgan Lee, the developmental feedback, delivery, estimates, and scheduled work are demonstration fixtures. No author-vault content was used.

The sidebar was 560 CSS pixels wide, captured at 2x device scale. Settings used a 780-pixel content area at 2x. The schedule preview is 526 CSS pixels / 1052 image pixels wide. Wiki display widths never exceed the original CSS capture widths; the newsletter uses identical source files at 460 and 526 pixels, respectively.

Refreshed Review, Pending edits, Editorialisms, Revision plan, auto-schedule preview, import launcher, all three settings tabs, Radial Timeline tracking, inline toolbar, and cut-file screenshots. Added active review and Editorialism detail views. Crops preserve complete relevant controls; no screenshot text or UI was painted in.

The schedule demonstrates six sessions across five working days, with editable 90–120 minute task estimates split into 45–60 minute sessions. Its finish forecast is October 2, ahead of the October 9 delivery deadline.

Newsletter mappings:

- `wiki/images/panel-revision-plan.png` → `Email/beehiiv/newsletters/vol-1-issue-2/assets/revision-plan.png`
- `wiki/images/delivery-schedule-preview.png` → same filename in the newsletter assets directory

Newsletter checked at 760px and 390px: all images decoded, no horizontal overflow, and both Editorialist images retain at least two source pixels per displayed CSS pixel.

## 3.0.0 planning refresh — October 12, 2026

Captured the 3.0.0 candidate UI in desktop Obsidian 1.14.4, in a separate
`Editorialist Release Demo` vault with synthetic scenes, documents, editor,
milestone, activity records, and author goals. No Author-vault content was used.

Six public images were added or replaced: editor engagement overview, author
goals, engagement history, revision schedule summary, engagement schedule
preview, and author schedule preview. The panel captures use a 460 CSS-pixel
sidebar at 2x device scale. Preview cards have a 524 CSS-pixel content area (526px including borders), captured at 2x; the wiki
displays them at 524px. Captures stop at complete relevant controls rather than
including a partial next card. All six were visually inspected. Earlier images
on unchanged review/settings workflows retain the September capture provenance.

Additional QA captures cover light/dark themes, 300/460px sidebars, empty and
populated planners, materials, document-linked goals, Queue/Days, and schedule
preview/apply. Native interactions confirmed engagement creation, a milestone
and task, sent activity with an opt-in archive, a separate no-file note, goal
creation, document selection, completion/reopening, both schedule applications,
and plan persistence across plugin reload. The reference archive matched its
source bytes. No horizontal overflow was observed in the checked states.

The engagement preview shows two 45–60 minute sessions on October 13; the author
preview shows those two sessions and a separate 45–60 minute query-letter goal
on October 14. These are separate plans, each with its own capacity. They are
illustrations of the planner, not a claim of shared capacity across both modes.

Native evidence and capture scripts are retained outside the public repository
in the session's `editorialist-3.0.0` artifact folder. Optional RT synchronization
is covered by current automated tests and the earlier integration acceptance;
this refresh did not repeat a live RT date-write round trip.

## 3.0.2 engagement refresh — October 13, 2026

Captured the 3.0.2 build (tag `3.0.2`, commit `044b4e9`) in desktop Obsidian
1.14.4. The `Editorialist Release Demo` vault was rebuilt from scratch with
synthetic scenes in `Book/` and documents in `Workshop/`; the engagement and
author plans were restored from the 3.0.0 capture's saved fixture (Morgan Lee,
the Nov 30 start, the "Series overview ready" milestone, both activity records,
and the archived series-overview copy). Three items were added so the redesigned
overview has content to show: a work queue (two 45–60 minute sessions of
"Revise the series overview" on Oct 14–15 and a 60–90 minute synopsis session
on Oct 20), a "Synopsis to Morgan" milestone with its task, and a finished
"Confirm the edit scope" task. No Author-vault content was used.

Same geometry as 3.0.0: a 460 CSS-pixel right sidebar at 2x device scale, dark
theme, pointer off the panel, each crop ending 12 px below a complete card and
no taller than 735 CSS pixels.

Replaced three images whose screens changed in 3.0.2:

- `panel-editor-engagement.png` — ends at **Next up**; the editor return card
  falls past the height limit.
- `engagement-history.png` — ends at the complete **Activity records** section;
  engagement history runs past the limit.
- `panel-revision-plan.png` — ends at the schedule summary, as before; it now
  shows Schedule as the second tab. The first queue card starts below the limit.

`panel-author-planner.png` was recaptured for comparison and kept: the goals
panel is unchanged in 3.0.2 (same layout, 1 CSS pixel of crop rounding).
The schedule-preview images come from a dialog 3.0.2 did not touch.

Added `plan-queue-cards.png` for the Revision Plan page: the same vault and
geometry, cropped from 12 px above the "Your work queue" heading to 12 px below
the third card (417 CSS pixels tall), captured after the overlay scrollbar
faded. It shows the three queued engagement-task sessions; engagement tasks
have no Open source icon, which the page now says.

Capture scripts and evidence are kept outside the public repository in the
session scratchpad.

## 3.0.4 manuscript-target refresh — October 19, 2026

Captured the 3.0.4 build (tag `3.0.4`) in desktop Obsidian 1.14.4, dark theme,
2x device scale, pointer off the captured area. Every panel header now carries
the manuscript selector ("Book · 6 notes", "Pride & Prejudice · 61 notes"), so
each image showing a panel header was retaken. No Author-vault content was used.

Demo vault, rebuilt from scratch with the 3.0.0 fixture as in the 3.0.2 refresh,
plus a `Book/Research` folder with two notes. The target was set through the
selector itself as a folder target on `Book` with subfolders and `Book/Research`
excluded. Queue dates moved to Oct 21, 22 and 27 to stay in the future.

- `manuscript-target.png` (new) — the selector dialog at its 640 CSS-pixel
  modal width, showing 6 eligible notes; shown at 520 px on Getting Started and
  the settings reference.
- `panel-editor-engagement.png`, `engagement-history.png`,
  `panel-revision-plan.png`, `plan-queue-cards.png` — same crops as the 3.0.2
  refresh, 460 CSS-pixel sidebar.

A throwaway copy of the Editorialist Capture Vault (Pride & Prejudice with
Radial Timeline), with the target set to Follow Radial Timeline. These replace
the September 25 images, which predated the current ED mark as well as the
selector, and are now captured at a 460 CSS-pixel sidebar instead of 560. One
leftover placeholder pending edit ("Something", scene 14) was replaced in the
copy with a realistic note.

- `panel-review.png` — idle, through the Reviewed list.
- `panel-review-active.png` — scene 1's pending edit, through the suggestion card.
- `panel-pending-edits.png` — summary and both pending items.
- `panel-editorialisms.png` — library through the second agenda card.
- `panel-editorialism-detail.png` — Character and consequence, through the
  Hand off to AI card.
- `settings-configuration.png` — 780 CSS-pixel content area, tab bar through
  Cut location; the Manuscript target section replaces the book folder override.

Kept: `panel-author-planner.png` (its header label is unchanged), the schedule
previews, `panel-import.png` (the launcher's opening screen is unchanged; only
its paste preview names the manuscript), the Core and Contributors settings tabs,
and the toolbar and cut-file close-ups.

## 3.0.6 goal-card refresh — October 27, 2026

Captured from commit `4d0d5bd` (the 3.0.6 candidate) in desktop Obsidian
1.14.5, dark theme, 2x device scale, 460 CSS-pixel right sidebar, pointer off
the panel. The `Editorialist Release Demo` vault was rebuilt from scratch with
synthetic scenes in `Book/` and `Workshop/Series overview.md`; the author goals
come from the 3.0.0 fixture, with start dates added so the new cards have a
time window to show. No Author-vault content was used.

- `panel-author-planner.png` — "Revise the series overview" (started Oct 13,
  hard deadline Nov 20: 24 days left, 37% of the time used) and "Polish the
  query letter" (starts Nov 9, target Dec 4: 13 days until you start). The crop
  ends 12 px below the second goal card and is 768 CSS pixels tall, past the
  usual 735 limit: the countdown and bar make each card taller, and one card
  alone could not show both a goal under way and one not yet started.

Also checked in light and dark at 300 and 460 CSS pixels; the countdown wraps
cleanly at 300 with no horizontal overflow.

## Two-step launcher — November 2, 2026

Captured from source commit `d894160` plus the copy-icon fix that follows it,
Obsidian dark theme, 2x device scale, in the `Editorialist Capture Vault`
(Pride & Prejudice sample) with its README open, so no review was waiting and
the launcher shows its plain two-step state. Captured with
`screencapture -l` on the window, so the pointer is not in the image. No
Author-vault content was used.

- `panel-import.png` — the whole launcher modal, cropped on its own border
  (613 CSS pixels wide, shown at 560). Recaptured the same day once the Word
  file became the launcher's first route (1226 × 1490 image pixels), with
  the same vault, theme and method. The modal's
  corners are 22 CSS pixels round, so it was rounded with `--radius 44`: the
  default 24 left the page behind showing through the corners.

## 3.1.0 refresh — November 3, 2026

Captured from origin/main at `e286a3d`, then from the working tree with the
fixes found during capture (the Today hero's "an earlier day", the response
tally and scene order, the Core overview's Backups line and the inventory
header). Desktop Obsidian 1.15.0, dark theme, 2x device scale, 460 CSS-pixel
right sidebar and 780 CSS-pixel settings content area, pointer off the
captured area, in isolated Obsidian profiles. No Author-vault content was used.

Every image the wiki shows now has rounded corners. Images that did not change
were rounded in place: panel and settings crops at the default 24 image pixels,
and `manuscript-target.png`, a modal cropped on its own border, at 44 to match
the modal's 22 CSS-pixel corners. Checked enlarged on light and dark pages.

**Synthetic planning vault** (`Editorialist Release Demo`, rebuilt): six scenes
in `Book/`, Workshop documents with word limits (series overview 1,500,
synopsis 2,500), and six chapters in `Drafts/Book 2/`. Morgan Lee's
developmental edit, with sessions on Nov 2 (overdue), Nov 3, Nov 5 and Nov 6.
Goals: "Draft Book 2", 50,000 words across November counting `Drafts/Book 2`,
and "Polish the query letter", starting Nov 4 with a hard deadline of Dec 4.
Today's words are real: the plugin recorded the folder's opening total, then a
new chapter was added through the vault (+509).

- `panel-today.png` (new) — through Your goal (706 CSS px); Coming up is below.
- `panel-author-planner.png` — the word-count goal above a goal that starts
  tomorrow. 845 CSS px, past the usual limit for the reason the 3.0.6 image
  gave: one card cannot show both kinds of goal.
- `panel-editor-engagement.png` — through Next up, which now shows the
  document's word limit and an Open button.
- `plan-queue-cards.png` — the overdue card's red edge and Overdue chip, and
  Open document on engagement tasks.

`panel-revision-plan.png`, `engagement-history.png` and both schedule previews
were compared and are unchanged apart from rounding.

**Pride & Prejudice capture vault** (a throwaway copy of the `Editorialist
Capture Vault`): author name Alex Rivera; the leftover placeholder pending edit
and an empty test contributor were tidied in the copy only. The fictional
Morgan Lee markup file from `Editorialist Capture Vault 3`, with four tracked
spelling changes added in scene 35 so one scene shows the copy-edit list, was
imported through Your editor's Word file as a copy editor: 8 edits and 3
comments across 4 scenes, all matched.

- `panel-review.png`, `panel-review-active.png` — same crops as 3.0.4, now
  headed Line edits.
- `line-edits-copy-edits.png` (new) — scene 35's four small changes, one
  unticked, with Accept 3 ticked and Reject 1 unticked.
- `response-window.png` (new) — the whole Response to Morgan Lee window (680
  CSS px wide, shown at 560 and 460), with a reply and a stet reason typed,
  rounded at 48 to match the window's own 24 CSS-pixel corners.
- `settings-core.png` — through Current revision. The Scene inventory now
  lists ten scenes, which would make the image 1,419 CSS px tall.
- `settings-contributors.png` — the directory and the new Backup section.
- `settings-configuration.png` — through You and your files.

`panel-pending-edits.png`, `panel-editorialisms.png` and
`panel-editorialism-detail.png` were pixel-identical to the current captures
and only rounded.

Also checked, not published: Today, the copy-edit list and the response
window in light theme and at a 300 CSS-pixel sidebar, with no overflow.

Retaken the same day, after the release, from the same vaults and crops:

- `panel-review.png` — the card now reads Next in this pass.
- `panel-editor-engagement.png` — Next up now marks the Nov 2 session
  Overdue in red, with a red edge, and the word-limit bar sits under the
  meta line.

## 3.2.0 refresh — November 10, 2026

Captured from main after `2d47246` with the Today subtitle and manuscript
target row fixes, desktop Obsidian 1.15.0, dark theme, 2x device scale, in a
rebuilt synthetic `Editorialist Release Demo` vault (Morgan Lee's engagement
with sessions moved to Nov 9 overdue, Nov 10 and later; the "Draft Book 2"
word goal, with today's words written through the vault after the plugin
recorded the opening total). No Author-vault content was used.

- `panel-today.png` — same framing as 3.1.0; the subtitle now reads Your
  books and goals and each session names its book.
- `manuscript-target.png` — the folder target with Book/Research excluded,
  now showing the Moved or renamed manuscript row below Include subfolders;
  640 × 796 CSS px, rounded at 44 to match the modal's corners. Focus was
  cleared before capture.

## 3.3.0 refresh — November 11, 2026

Captured from main at `845913e` in an isolated desktop Obsidian, dark theme,
2x device scale, in a new synthetic vault (`scratchpad/capture/vault-wiki`):
made-up scenes, Morgan Lee's developmental edit starting Nov 17 with documents
due Nov 1, Nov 13 and Nov 17, author name Alex Rivera, and the "Draft Book 2"
word goal with today's words written through the vault after the plugin
recorded the opening total. Morgan Lee's copy edit was a synthetic .docx
brought in through Your editor's Word file. No Author-vault content was used.

- `panel-editor-engagement.png` — 460 CSS px sidebar, through Next up: the
  placard with the engagement bar (preparation under way, a combined mark),
  the notes icon lit, and the cushion bar with six days left.
- `engagement-documents.png` (new) — the Documents section on its own, cropped
  from a 435 CSS px sidebar capture: one sent card, three not sent, the
  Manuscript card's amber Aim · Due line. 450 × 750 CSS px.
- `panel-today.png` — the Now card inside its cushion, with Open engagement;
  Up next; Your goal.
- `plan-queue-cards.png` — three engagement-task cards with the circle in the
  kind line. Finish early by was set to 4 days for this capture so the plain
  Aim · Due label shows; at 14 the card shows the cushion bar instead.
- `response-window.png` — the thread-card layout with chips and the pinned
  bar; the window is now 720 CSS px wide (shown at 560), rounded at 48.

Seen in another capture, not published: at a 435 CSS px sidebar the
engagement bar's combined mark at the start date and the bare milestone just
after it overlapped.

## November 14, 2026 — docs site review

All 24 wiki images were checked against the 3.4.1 code for docs.radialtimeline.com/editorialist/ (which is built from the published wiki), and every on-screen label matched. Two were retired, and both moved to `docs/wiki-archive/images/`:

- `panel-side-cut-closeup-rounded.png`: Line Edits now shows the cut file as a Markdown code block, matching `CutArchiveService` (frontmatter, then the `%% editorialist-cut %%` header and the text). Settings Reference drops its second copy; its text lists the fields.
- `settings-radial-timeline-rounded.png`: removed from Radial Timeline Integration, whose text already says what the placard said.

`ui-toolbar-closeup-rounded.png` stays in the wiki. The docs site shows a live HTML version of the toolbar in its place.

## November 14, 2026 — planner and engagement refresh

Captured from main at `79a323e` plus the Today spacing fix that follows it, in
an isolated desktop Obsidian 1.15.0 (its own profile, started with a debugging
port and driven and captured through it, so no pointer is in any image). Dark
theme, 2x device scale, 460 CSS-pixel right sidebar. The vault was new and
made up: six scenes in `Book/`, Workshop documents with word limits, seven
chapters in `Drafts/Book 2/`, Morgan Lee's developmental edit starting Nov 30,
and the goals "Draft Book 2" (50,000 words in November) and "Outline Book 3".
Hours were two a day, Monday to Friday. No Author-vault content was used.

The sessions in these images were made by the plugin: Fill my days was run in
the vault with 11 hours of engagement tasks and 15 of goals, editor's work
first, and its plan applied (26 sessions over 13 days).

- `fill-my-days.png` (new) — the Preview step, the whole window (560 CSS px
  wide, shown at 520), rounded at 44 to match its corners. It replaces the
  retired `author-schedule-preview.png`.
  Retaken November 15, 2026 from main at `17ffdd5`, same rig, on a second
  made-up vault: two hours a weekday, the goal "Draft Book 2" (25,000 words by
  Nov 30 at 750 words an hour) and Morgan Lee's edit starting Nov 30 with five
  tasks and no times typed. It now shows the plan Fill my days opens on when a
  goal is larger than the days there are: "Your days are planned", "More than
  your days hold" and "Later than you aim for". Same width and radius.
- `panel-author-planner.png` — the one-page planner through Your days (700
  CSS px); the goal cards moved to their own image.
- `author-goals.png` (new) — Your goals with both cards (514 CSS px).
- `panel-editor-engagement.png` — the three tabs, through Next up. The aim day
  is still ahead, so there is no cushion bar.
- `engagement-documents.png` — the one-line documents, with Synopsis open. Now
  the full 460 CSS-pixel panel width.
- `engagement-history.png` — the History tab's Activity records.
- `panel-revision-plan.png` — the Schedule tab through Your days and the Fill
  my days button; progress and the summary are below.
- `plan-queue-cards.png` — three cards with single-figure estimates.
- `panel-today.png` — through the Now card. For this one image, Saturday was
  given two hours and the first two sessions were moved to today, so the Now
  card and the week strip have something to show.

Kept: `delivery-schedule-preview.png` (a delivery's schedule preview, which
needs imported feedback; its layout is unchanged) and every review, import and
settings image.

## 3.5.1 Fill my days refresh — November 19, 2026

- `fill-my-days.png` — replaced by the capture made while the preview's
  wording was rewritten (main at `ad4937b` plus the change that became
  `1a5e4ba`, taken minutes before it was committed). Separate Obsidian, made-up
  vault `Demo Vaults/Testing Vaults/2026-11-19 Fill my days fit`: one
  engagement for Book 1 with five tasks in a set order, two of them due Nov 16,
  and a 1,000-word goal. It shows the Preview step: "Planned · 2 finish after
  the due date", After the due date and Past the early completion date.
  1226 × 2202, 2x, dark, rounded at 24 px; the release notes for 3.5.1 use it.

## 3.6.0 release pictures — November 28, 2026

Captured from main at `ac90fab` in a separate Obsidian 1.15.1 with its own
profile, driven and captured through its debugging port, so no pointer is in
any image. Dark theme, page zoom 100%, 2x device scale, 460 CSS-pixel right
sidebar. The vault is made up: `Demo Vaults/Testing Vaults/2026-11-28
Editorialist 3.6.0 screenshots`, built from the 3.5.1 vault. Morgan Lee's
developmental edit starts Dec 14, with a query letter, series overview,
synopsis and manuscript, two hours set aside Monday to Saturday, sessions from
Nov 16 to Dec 11 (one on Nov 19 left undone), and four made-up export files in
`Exports/`. The day of the capture is Saturday, Nov 28. No Author-vault content
was used.

The release notes for 3.6.0 use all three, from commit `d339026`.

- `schedule-calendar.png` (new) — the engagement's Schedule tab from the panel
  header through the Your days card (460 × 556 CSS px): last week, the day
  segments above this week, today ringed, and the weeks ahead. Rounded at 24.
  After the release it replaced `panel-revision-plan.png`, the wiki's picture
  of the same tab, under that name (same framing; 920 × 1112). The release
  notes keep loading it from `d339026`.
- `record-sending-recent-exports.png` (new) — the Record sending window for
  Series overview, cropped on its own border (560 × 676 CSS px), with three
  files under Recent exports. Focus was cleared first. Rounded at 44 to match
  the window's corners. Shown at 520 on Editor Engagement, under Record sending
  a document.
  Replaced on Nov 28 by the two-field Record sending window, from the same
  vault: Series overview with Series overview Nov 27.docx chosen from Recent
  exports, focus cleared (480 × 403 CSS px). Rounded at 24. Shown at 480. The
  3.6.0 release notes keep loading the old picture from `d339026`.
- `editor-dialog.png` (new) — the window the editor's name opens, cropped on
  its own border (560 × 373 CSS px). Rounded at 44. Shown at 520 on Editor
  Engagement, under Create an engagement.

## 3.7.0 release pictures — December 1, 2026

Captured from main at `b170844` in Obsidian Test (1.15.1, its own profile),
through its debugging port. Dark theme, 2x device scale, 300 CSS-pixel right
sidebar. The vault is `Demo Vaults/Testing Vaults/2026-11-28 Editorialist batch
cleanup`, a copy of the Sherlock demo vault with three cleaned scenes in The
Valley of Fear. Two scene notes had their modified time set (scene 3 this
morning, scene 1 yesterday) so Last edited reorders the list.

- `reviewed-last-edited.png` (new) — the Reviewed card alone, sorted by Last
  edited (247 × 120 CSS px, 16 px padding). Rounded at 24. Shown at 320 on Line
  Edits, after the panel's section list. The sort menu itself could not be
  captured: it does not open in a background copy.
- `goal-date-not-updating.png` (new) — a goal card whose Radial Timeline book
  is missing, from the same vault with a made-up goal linked to a book id that
  does not exist (319 × 381 CSS px, dark, 300 px sidebar). Captured Nov 30 from
  `b170844`. Rounded at 24. Shown at 320 on Author Planner, after the list of
  causes.
- `panel-author-planner.png` — retaken from 3.7.0 (`1814b63`) so it shows the
  calendar 3.6.0 introduced: last week, This week's line and bars, the weeks
  ahead. Vault: `Demo Vaults/Testing Vaults/2026-12-01 Author planner picture`,
  a copy of the 3.6.0 screenshot vault with two made-up goals, Draft Book 2
  (30,000 words, Nov 16 to a hard Dec 31) and Outline Book 3 (starts Dec 7,
  due Jan 15), and a filler chapter in `Book 2/` so the draft reads 40%. Fill
  my days was run and its plan used (37 sessions). Dark, 460 CSS-pixel sidebar,
  header through Your days with 12 px padding; the tab bar's edge was trimmed
  and 11 CSS px of the panel's own colour added above the header. The overlay
  scrollbar was hidden for the capture. Rounded at 24.
- `panel-today.png` — retaken the same way from the same vault, header through
  the Now card (436 × 706 CSS px before trimming), so the week shows the bar
  under each day that 3.6.0 added. Rounded at 24.

Checked and kept: `fill-my-days.png` uses the same Preview grid as 3.7.0; only
its key now also lists "some planned" and "day off". `panel-revision-plan.png`
was retaken for 3.6.0. No other wiki picture shows a calendar.

Also checked and kept: `delivery-schedule-preview.png` (November 3). The Plan
all open work preview is built the same way in 3.7.0, and its styles have not
changed since; the later style work went to Fill my days. Its description on
Revision Plan said six sessions over five working days and now matches the
picture.

## Pass and round refresh — December 25, 2026

Captured from main at `60cad29` (3.8.1, after PR #52's pass and round wording)
in Obsidian Test 1.15.1 with its own profile, driven and captured through its
debugging port, so no pointer is in any image. Dark theme, page zoom 100%, 2x
device scale, 460 CSS-pixel right sidebar. The vault is a throwaway copy of the
Pride & Prejudice demo vault, `Demo Vaults/Testing Vaults/2026-12-25
Editorialist wiki pictures`, with the target set to Follow Radial Timeline. The
`Editorialist Capture Vault` the earlier pictures came from is no longer on the
Mac. No Author-vault content was used.

Made-up fixtures: one developmental pass from Morgan Lee, 13 edits and a memo
across ten scenes, imported through the plugin, with scene 35's edit applied;
the Editorialism "Character and consequence" with three directives, and a note
holding Morgan Lee's letter; an editor engagement starting Jan 4, 2027, expected
back Jan 22; and three work plan sessions on Dec 28, 29 and 30. The capture day
is Friday, Dec 25, 2026.

- `panel-review.png` — through the Reviewed card (460 × 795 CSS px). It now
  shows the edit grid under Next in this pass.
- `panel-review-active.png` — scene 1's pending edit, through the suggestion
  card (460 × 691 CSS px).
- `panel-editorialism-detail.png` — through the last directive (460 × 828 CSS
  px). The detail view now puts the directives first; the estimate and Hand
  off to AI cards sit below them, and the delivery dates are no longer at its
  top.
- `panel-revision-plan.png` — the Schedule tab through Fill my days (460 × 514
  CSS px). The work plan moved to its own picture.
- `plan-queue-cards.png` — Work plan, the list that replaced Your work queue
  on Dec 18, with its three cards (460 × 446 CSS px).
- `delivery-schedule-preview.png` — the Plan all open work preview, cropped on
  its own border (738 × 779 CSS px, shown at 524). Use this plan is now in the
  dialog's footer, outside the picture.
- `panel-import.png` — the launcher from scene 2, with no review there, cropped
  on its own border (780 × 510 CSS px, shown at 560). It shows the scene
  choice, Prepare for AI and Paste AI feedback.
- `settings-core.png` — 780 CSS-pixel content area, tab bar through Current
  revision (780 × 452 CSS px). The overview card is gone; the tab opens with the
  book name and the Core guide link.

Every crop was rounded by the capture command: 12 CSS px for the panel and
settings crops, and the element's own radius for the preview (12) and the
launcher (10).
