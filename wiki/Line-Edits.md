The Line edits mode is traditional Editorialist: scene-level passes with line edits, cut / move / condense / expand suggestions, `%%query: question%%` responses, and memos for a scene. Open it with the **Open line edits** command or choose **Line edits** from the mode menu.

<p align="center"><img src="images/panel-review-active.png" alt="Line edits showing one pending change in Darcy’s Letter, with the original and revised sentence, the editor's reason, and Morgan Lee as its source" width="460"></p>

## Idle state

<p align="center"><img src="images/panel-review.png" alt="Line edits view with the manuscript target, the next scene in the pass, the edit grid, the other scenes with pending changes, and the reviewed scene ready to clean" width="460"></p>

Between sessions the panel shows:

- **Active book** — which book Editorialist is currently scoped to (via [Radial Timeline](Radial-Timeline-Integration) when installed).
- **Continue review / Next in this pass** — the scene to pick up next, with **Resume review** or **Start scene**. Pending edits has its own mode.
- **Line edits** — a grid with one dot for each copy edit and editorial-pass edit in this round, scene by scene. See [The edit grid](#the-edit-grid).
- **Up next** — the other scenes with suggestions still to review, in story order. Click a row to open that scene's review.
- **Reviewed** — every scene you have finished, in the same rows as Up next, directly beneath it. Click a row to reopen that scene's review and step back through what you decided. A scene you have already cleaned has no review block left, so its row simply opens the scene and shows when it was cleaned; rows whose review block is still in the note keep a **Clean** button. The list reads in **Narrative order**, like Up next. To find the scene you worked on last, choose **Last edited** in the list's header: the scenes edited most recently come first, and each row says when it was edited. Editorialist remembers your choice for this vault.
- **Recent passes** — a disclosure with your recent passes and their accepted, rejected, and rewritten counts. The number beside the name counts passes. Passes over the same scenes share one row, which adds their counts together.
- **Contributors** — a compact view of who has been suggesting what.
- **How Editorialist works** — a collapsible overview of the workflows, opened automatically only in a new vault.

<p align="center"><img src="images/reviewed-last-edited.png" alt="The Reviewed list sorted by Last edited: 3 The Tragedy of Birlstone, edited 2h ago, then 1 The Warning, edited 15h ago, then 2 Sherlock Holmes Discourses, edited 2d ago" width="320"></p>

### Panel controls

| Control | What it does |
|---|---|
| **View name / chevron** | Choose Today, Line edits, Pending edits, Editorialisms, Editor engagement, or Author planner. The Ed logo stays the same. |
| **Import** | Open the launcher. At narrow widths this becomes a **+** button. |
| **… → Editorial deliveries** | Group passes and Editorialism files by handoff, record dates, and start planning. |
| **… → Insert author query** | Add a `%%query: …%%` question to the manuscript. |
| **… → Open cut file** | Open the active scene’s existing cut file. |
| **… → Clean resolved passes** | Remove resolved blocks from earlier in-scene imports only. |
| **… → Clear feedback from scenes…** | For earlier in-scene imports, remove the review blocks of the current pass, or of all remaining passes in this book, from their scenes, without counting unfinished feedback as rejected. Manuscript changes and recorded decisions remain, and the round carries on. When a pass from a person is finished, a second window asks first, because your response to your editor is built from that feedback. |
| **… → Settings** | Open Editorialist settings. |

Use the editor toolbar, right-click menu, or command palette to back up selected prose to a cut file. The right-click **Ed —** items appear only in scene notes of the active book, and act on the note and selection you right-clicked.

## The edit grid

The edit grid shows a round of edits as dots, one for each edit, grouped by scene in story order. **Today** shows the whole grid for the active book under **Edits in** *(book)*. Each panel shows its own part of it: **Line edits** shows copy edits and an editorial pass's edits, **Editorialisms** shows the directives of every active agenda (and an open agenda's own, under **Directives**), and **Pending edits** shows one dot for each pending edit.

- **The color shows the kind of work:** a copy edit, an edit from an editorial pass, a directive from an Editorialism agenda, or a pending edit, in yellow.
- **The fill is where it stands.** A hollow dot is still to do, a solid one is done (accepted or rewritten), and a faint one was declined. A directive you deferred is faint too.
- **A diamond marks AI work.** Other edits use circles. Both shapes use the same fills. The legend counts what is left of each kind and how many an AI made, for example *11 of 22 to do · 3 AI*.

Hover a dot to see a card with its kind of work, whether it came from your editor's Word file or from an AI, where it stands, its scene or agenda, and the edit itself. Click the dot to go to it: an edit opens its scene's review with that edit selected, a directive opens its agenda in the Editorialisms panel, and a pending edit opens the review of that scene's pending edits.

Hold **Shift** over a dot to find its scene without leaving the grid. The scene lights up wherever it is shown: on Radial Timeline's timeline and Timetable, in the file list, in a base, and on an open canvas. You stay on the grid, and letting go of Shift or moving off the dot puts the light out. A directive lights the first scene it is anchored to, or the scene it covers; a directive about the whole manuscript keeps the view as it is.

### Rounds

The grid keeps a record of the current round, so an edit stays on it after you clean its scene, with your last decision. Clicking that dot opens the scene. When a round is finished, open the **…** rounds menu at the top right of Today's grid:

- **Start a new round** takes the handled edits off the grid. Edits still to do stay. It is ready once at least one edit in the round is handled.
- **Archive this round and start a new one** does the same, and keeps the round's totals under **Earlier rounds** in the same menu, one line per round with its dates and how many edits were done.

Each asks you to confirm first. Your scenes and your decisions stay exactly as they are. From then on, the grid shows the edits still to do and every pass you bring in. Today also draws your pending edits, but they are not part of the round: the count reads, for example, *22 of 23 handled · 3 pending*, and a new round leaves them where they are.

With nothing in the round, Today shows an empty tray, **Your first round starts here** or **Ready for the next round** with the last round's totals, and offers **Bring in edits** and **Start an agenda**.

## Review sessions

Starting a workflow card (or importing feedback) begins a **guided review**. The panel reads the separate review file and walks you through the suggestions scene by scene. It also reads earlier blocks still in your notes. A scene can hold multiple passes from different manuscript shares or reviewers.


### What a pass can ask you to do

| Type | How it helps during a pass |
|---|---|
| **Replace** | Compare the original passage with a proposed replacement. |
| **Insert** | Add text at the start, at the end or beside a named passage. Check the destination before applying. |
| **Move** | Send a passage to a specific before / after destination. |
| **Cut** | Remove a passage, optionally backing it up to the scene's cut file first. |
| **Condense** | Tighten an overlong beat into a shorter version. |
| **Expand** | Add development, pacing, interiority, or connective tissue. |
| **Memo** | Capture general scene thoughts, strengths, issues, or reviewer context without applying a line edit. |

Choose a row to read the suggestion. **Copy** puts proposed prose on the clipboard. **Apply** in the editor bar changes the manuscript. For a move, **Place before** or **Place after** names the final position. The arrow beside **Jump** points to the destination in the current scene. A manual edit shows the passage and the editor’s guidance. After editing the scene yourself, choose **Mark as rewritten** to record that decision.

### Copy edits

A copy edit is many small changes: a comma, a hyphen, a spelling. When a scene has two or more of them, they appear together in one list at the top of the panel instead of as a card each. Each row shows the change inside its sentence, the old words struck through and the new ones highlighted. Select a row to see that change in the scene.

<p align="center"><img src="images/line-edits-copy-edits.png" alt="Line edits showing four small copy edits in one scene as a ticked list, one unticked, with Accept 3 ticked and Reject 1 unticked" width="460"></p>

Every change starts ticked. Untick any you don't want, then choose **Accept** for the ticked ones (the button counts them: **Accept 3 ticked**, or **Accept all 4** when every change is ticked). **Reject** turns down the unticked ones in one step (**Reject 1 unticked**); leave them unticked to think about later instead. **Tick all** (or **Untick all**) changes every row at once. A change counts as small when it alters a few words in one or two places; larger rewrites, moves, and suggestions that only give direction keep their full cards below.

**Undo all** takes back everything you just accepted in that scene, even after the scene is complete. It works as long as you haven't changed the scene in any other way since; after that, use Obsidian's own undo.

When the same fix appears in a later scene of the same import, such as *grey → gray*, its row says where you accepted or rejected it before, and a fix you rejected more often than you accepted arrives unticked. Your ticks, and where you accepted or rejected each fix, are kept when you close the panel or restart Obsidian.

### Checking a move

Read **Move this passage** first. **Place before** or **Place after** shows which side of the destination the passage will land on. Choose **Jump** to inspect the destination in the scene. Only **Apply** moves the passage.

<p align="center"><img src="images/panel-review-move.png" alt="A Move suggestion showing the passage and the sentence it will follow" width="460"></p>

### When the words are already there

If an addition already appears in the scene, Editorialist may ask you to check it by hand. This can happen after importing notes you started working through before the import, or when you meant to repeat a line. Read the passage in context and add a second copy yourself only if you want the repetition. Choose **Mark as rewritten** when you are finished.

### Advisory suggestions

**Condense** and **Expand** sometimes provide guidance without replacement prose. The panel labels these suggestions **Manual edit**. Rewrite the passage yourself and choose **Mark as rewritten**, or reject the suggestion.


### Navigation and filters

- **Previous / next** moves through suggestions; the pass hands off to the next scene when the current one is resolved.
- **Go to** opens the available links to **Passage**, **Review note** and, for a move, **Destination**. The **Jump** button beside the destination also takes you there without moving any text.
- **Contributor filter** — appears only when a session contains suggestions from **more than one contributor**. A dropdown limits the view to one contributor, and a star button shows only [starred contributors](Settings-Reference#contributors-tab). With a single-reviewer pass the row stays hidden.
- **Collapse controls** — fold away processed suggestions, pending edits, and comments to reduce noise.

### The suggestion toolbar

<p align="center"><img src="images/ui-toolbar-closeup-rounded.png" alt="Closeup of the inline suggestion toolbar with operation status and action buttons" width="620"></p>

Each highlighted suggestion gets an inline toolbar in the editor:

| Action | Trigger | Effect |
|---|---|---|
| **Previous** | Click | Select the previous suggestion in the session |
| **Next** | Click | Select the next suggestion in the session |
| **Apply** (Replace / Insert / Cut / Condense / Expand / Move) | Click | Apply this suggestion to the prose |
| **Apply and advance** | Shift + click | Apply, then jump to the next suggestion |
| **Apply to all** | Shift + Cmd + click | Stage every eligible suggestion in this scene and show a Cancel/Confirm bar — see [Apply to all](#apply-to-all) below |
| **Defer** | Click | Skip for now; the pass can finish later |
| **Rewrite myself** | Click | Take the suggestion as a prompt and write your own version |
| **Copy to cut file** | Click | Archive the target text to the [cut file](Settings-Reference#configuration-tab) before deciding |
| **Open cut file** | Shift + click Copy to cut file | Open the scene's cut file |
| **Reject** | Click | Decline the suggestion |
| **Undo** | Click | Replaces Reject once you've just applied a change — undoes that single applied edit (see [Undo](#undo)) |
| **Hide toolbar** | Click | Dismiss the overlay without deciding |
| **`*` legend** | Hover or focus | Reveals a compact reference for every action's icon and modifier-key shortcut |

An **↑ / ↓** indicator next to the Hide-toolbar button shows, for Move suggestions, whether the destination anchor is above or below the highlighted text.

### Status chips

The toolbar's meta row shows the current operation type, plus:

- **Scene progress** — a label for where this scene sits in a multi-scene pass.
- **`Entry n/N`** — the selected suggestion's position among all suggestions in the session.
- Conditional counts, shown only when their count is greater than 0: **N accepted**, **N pending**, **N rejected**, **N unresolved** (hover for which suggestion numbers), **N deferred**, **N rewritten**.
- A green **"pass complete"** chip once every suggestion in the scene has a resolved status.

### Apply to all

Shift + Cmd + click on **Apply** stages every eligible suggestion in the current scene — not just suggestions of the same type as the one you clicked — and swaps the toolbar into a **"Apply to all?"** confirm bar showing how many changes are staged, with **Cancel** and **Confirm** buttons. Nothing is written to the note until you click **Confirm**. Suggestions that are unresolved (their target text couldn't be matched), already decided, or moves (which need a destination decided individually) aren't included.

### Toolbar modes

The toolbar isn't only the per-suggestion editor above — it switches to a different mode depending on where you are in the pass. In order of priority:

| Mode | When you see it | Title | Actions |
|---|---|---|---|
| **pending_edits_review** | Working the [Pending Edits](Pending-Edits) queue | "Pending edits" | Previous, Next (leave item in pending edits), Complete and remove from pending edits, Copy to cut file |
| **applied_review** | Reviewing changes just written by Apply to all | "Review applied changes" | Previous, Next, Undo |
| **completed_review** | Every suggestion in the review you're in is decided | The same title as the panel's completion card: "Scene complete", "Pass complete", or "All revisions complete" | Previous, Next, Undo (if a change is still undoable) |
| **accepted_review** | Nothing else needs a decision but you're looking back at what was accepted | "Review accepted changes" | Previous, Next, Undo (if available) |
| **handoff** | The current scene's revision notes are all resolved and the pass can move on | "Scene complete" (or "Note complete"), or "All revision notes are resolved" on the final scene | Next scene / Finish pass |
| **panel** | Open suggestions remain further down the note than the visible editor viewport | "Continue in this scene" / "this note" | none — resume from the side panel, not the editor toolbar |
| **bulk_confirm** | Right after Shift + Cmd + click on Apply | "Apply to all?" | Cancel, Confirm |
| **review** | A suggestion is selected and still open | operation badge + status chips | the full action set above |

`handoff`, `panel`, and `completed_review` are ordinary stops in a normal pass, not error states — they mean, respectively: this scene is done and ready to advance; there's more to do further down the note than fits the current view; and everything in the review you're in is decided. For what each completion title means, see [Pass completion](#pass-completion).

### Editorialisms

When the scene under review is covered by [Editorialism](Editorialisms-Panel) directives, they appear in an **Editorialisms** card in the panel, above the suggestion list. The card is present for the whole session — while you work the suggestions, at the scene-complete handoff, and after the pass is finished. It starts folded, and its header already says whether there is work in this scene: **2 here · 3 elsewhere** counts unfinished directives with work in this scene against those whose passages all sit in other scenes.

**What leads.** The card puts the work you can do here first:

1. Directives with passages in this scene.
2. Directives whose range or subplot covers this scene without naming particular passages. These show their reach, such as "Across scenes 13–22".
3. Directives whose passages all live in other scenes, folded behind one **N more with passages in other scenes** line.

Within each group, directives with open passages here come first, and a directive still waiting on a decision comes before one that only needs carrying out, because the decision unblocks every passage it names. Finished directives stay on the card, struck through and sorted last, so you can see a click you made by mistake and undo it. The card also hides a leading tracking code (such as `C04 —`) and markdown emphasis to keep the text readable. Your Editorialism file is never rewritten.

**One at a time.** When more than one directive belongs to this scene, the card shows one at a time: **1 of 4**, a **Next** button (**Back to first** at the end), and **Show all** for the full list. The full list offers **One at a time** to go back. Marking the directive you are on done moves you to the next one; the finished directive stays at the end of the list. Moving to another scene starts again from the top.

**Status circles.** You get one status circle for each piece of work in this scene. A directive with a single passage here has one circle, and it tracks that passage. A directive with several passages here gives each passage its own circle and none to the sentence. A directive with no passages here carries its own status. Clicking a circle opens a menu naming every status (**Open**, **In progress**, **Done**, **Deferred**, **Question**) with the current one checked. Your choice is written to the Editorialism file. The menu also offers:

- **Mark the whole directive done** (or **Reopen the whole directive**), on a passage's menu, so the directive's own status is always within reach.
- **Ask a question…** (or **Edit your question…**), described below.
- **Draft fixes with AI…** copies a prompt asking an AI for a pass that carries out this directive. Your recorded decision goes with it, and you import the reply like any other feedback. See [Handing directives to AI](Editorialisms-Panel#handing-directives-to-ai).

**Getting to the passage.** Click the directive's sentence to jump to the first open passage it names in this scene, or click a quoted passage (marked with a locate icon) to jump to that one. The passage flashes briefly in the editor so your eye finds it. With reduced motion turned on, it holds a stronger highlight instead.

**Decisions and questions.** A directive that asks you to choose ("Choose her age", or a `[?]` item) shows **Decision needed** with a **Decide** button. Your answer is written to the directive's line as `[decision:: …]`. From then on **Decided: …** leads the directive, with **Change** beside it, so each passage becomes a quick check against an answer you already gave. Choosing **Question** from a status menu, or **Ask a question…**, asks you to write the question down. It is saved on the line as `[question:: …]` and shown under the directive as **Your question**, with **Edit**. Canceling leaves the line as it was. See [Decisions](Editorialisms-Panel#decisions) and [Questions](Editorialisms-Panel#questions) for the full behavior.

**Passages in other scenes.** A directive whose passages all sit elsewhere says where they are, for example "2 passages in scenes 26 and 27". Those scenes are named, not linked. Leaving mid-pass would abandon the pass you are working, so walking a directive across scenes stays the [Editorialisms panel](Editorialisms-Panel)'s job.

**On the suggestion card.** When the selected suggestion sits in a paragraph that an open passage of an unfinished directive also names, the suggestion card shows that directive under **Editorialism on this passage**. Its **Done** button marks just this passage done, so you can deal with the structural note while you are already in the prose. Whether the directive as a whole is finished is still yours to set in the Editorialisms card. A directive that needs a decision shows **Decision needed** and **Decide** here too. Matching works by paragraph, so a line edit and a directive's quoted fragment don't need to cover the same words. A passage you have rewritten past recognition stops matching rather than pointing somewhere wrong.

Two behaviors are deliberate:

- **Directives never keep a pass from finishing.** They are not part of the pass. A pass finishes on its suggestions alone, whatever state the directives are in.
- **There is no Apply.** A directive carries no replacement prose, so nothing here is ever written to the manuscript. Marking every passage in a scene done also does not mark the directive done — that stays your call.

Directives scoped to the whole manuscript do not appear here: they apply everywhere, so they cannot point at a passage in this scene.

### Context across scenes

Many revision decisions involve more than one scene: a hat worn in three scenes, a reunion that a later scene already treats as fact, an age that has to agree in six places. When other scenes bear on the selected suggestion, its card gains an **Across scenes** row listing them by number. Expand it to read the relevant paragraphs without leaving the scene you're reviewing.

Each paragraph is labeled with the reason it is shown:

| Label | Where it comes from |
|---|---|
| **Quoted reference** | A verbatim fragment from the entry's optional `Context:` field, or a passage in another scene named by an Editorialism directive on this paragraph |
| **Shares …** | A scene the suggestion's Why mentions by number ("scene 65"), narrowed to the paragraphs that share the suggestion's distinctive names, such as **Shares Terminus, XO** |

If a scene the Why mentions has no paragraph sharing a name, nothing is shown for it rather than an arbitrary paragraph. Long paragraphs are clipped; click one to read it in full. The section shows up to five scenes and three paragraphs per scene. Reviewers add `Context:` to an entry when a fix depends on another scene; see [Importing Reviews § Context across scenes](Importing-Reviews#context-across-scenes). Context is never applied to your prose.

**Open beside** opens that scene in a side pane without taking focus and selects the paragraph, so you keep your place in both the scene and the review. Every jump reuses the same side pane instead of piling up tabs. If the paragraph has changed since it was found, the scene still opens and a notice tells you, rather than selecting the wrong text.

Across scenes reads only manuscript prose. Frontmatter, comments, headings, code blocks, and review blocks are never matched.

To check a detail yourself across the book, use Obsidian's search scoped to the book folder, for example `path:"Book/" -path:Cut "Terminus"`. Editorialist's own **Find selection across scenes** command was removed in 3.0.3 because Obsidian's search finds the same passages.

### Cut-file preview

A scene's cut file after one backup:

```markdown
---
Class: Cut
---

%% editorialist-cut
source: selection
scene: Pride & Prejudice/1 Bingley Arrives.md
backed-up: 2026-09-25T18:28:38Z
%%

It is a truth universally acknowledged, that a single man in possession of a good fortune must be in want of a wife.

---
```

**Copy to cut file** saves a passage without changing the scene. The editor bar uses the current Cut or Condense passage first, then selected text. The right-click menu and command palette prefer selected text. If the live passage has changed, the suggestion can supply the saved wording. The cut file keeps the archived text with source metadata, while the review suggestion stays active until you accept, reject, rewrite, or defer it.

### Suggestion statuses

Every suggestion moves through an explicit lifecycle:

```
pending ──→ accepted
       ──→ rejected
       ──→ rewritten   (you applied your own version)
       ──→ deferred    (decide later; keeps the pass open until resolved)
       ──→ unresolved  (couldn't be matched or needs attention)
```

### Undo

In the editor bar, **Undo** takes back the most recently applied change while you stay on that note. For copy edits, **Undo all** takes back everything accepted from the scene's list. Rejecting, deferring, and rewriting have no undo. Suggestions whose target text can't be found in the note (paraphrased targets, already-applied edits) are flagged by match type — exact, multiple matches, not found, or already applied — so nothing is ever applied against the wrong text. A suggestion that would break the italics or bold in its passage is shown but left for you to make by hand; see [Matching against the manuscript](Importing-Reviews#matching-against-the-manuscript).

### Pass completion

A pass finishes only when every suggestion in it has a resolved status (accepted, rejected, or rewritten). Scenes you deleted or cut don't count. If pending, unresolved, or deferred items remain, Editorialist pauses and tells you what's left. On completion, the pass is recorded: per-scene polish frontmatter (`Editorialist.revision`, `Editorialist.revision_updated`), contributor acceptance stats, and the activity history all update.

The completion card depends on whether the whole pass is decided, not just the scene in front of you:

| Card | When you see it | What it offers |
|---|---|---|
| **Scene complete** (or **Note complete**) | You finished this scene, but other scenes in the same pass still have suggestions to review | A quiet checkpoint that says how many scenes in the pass remain, with **Review changes** and **Close review** |
| **Pass complete** | Every scene in the pass is decided, and other scenes in the book still have pending passes | **Clean review blocks**, **Review changes**, **Import new revision notes**, **Close review** |
| **All revisions complete** | Every scene in the pass is decided and nothing else is pending | The same actions as Pass complete |

Under **Scene complete** and **Pass complete**, a card lists the changes you kept as written or rewrote, each with its reason, so you can add one with **Say why you kept it**.

The checkpoint never offers Clean. Cleaning removes review blocks from every scene in a pass, so cleaning early would strip them from scenes you haven't reviewed yet. Editorialist won't clean a pass until all its scenes are decided. Once a pass has been cleaned, its card offers only **Import new revision notes** and **Close review**.

When other scenes still hold pending passes, the **Continue review** / **Next in this pass** card and the **Up next** list follow the completion card, so you can go straight on to the next one.

A completion duration is shown only for a finished pass that recorded a real start time. A pass that finished as a single-scene session has no such timestamp, so it reports no duration rather than an approximate one.

The completion card keeps the scene's memos and any [Editorialisms](#editorialisms) beneath it, so the reviewer's framing is still readable after the pass rather than only during it. A comments card you collapsed while reviewing is reopened when the pass completes; collapsing it again in the completion view stays collapsed. **Review changes** re-enters the pass to walk what you accepted, and the memos stay in view there too.

## Pending-edits review

See [Pending Edits](Pending-Edits) — its own panel mode, available from the shared mode selector for active-book author notes and Radial Timeline Inquiry follow-ups.
