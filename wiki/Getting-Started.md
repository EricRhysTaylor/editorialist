## Install

Editorialist is **desktop only** — it won't appear or load on Obsidian mobile.

Install from the Obsidian Community Plugins directory:

1. In Obsidian: **Settings → Community plugins → Browse**, search for **Editorialist**.
2. Install, then enable it.

(To install a specific version manually, grab `manifest.json`, `main.js`, and `styles.css` from the [latest release](https://github.com/EricRhysTaylor/Editorialist/releases) and place them in `<your-vault>/.obsidian/plugins/editorialist/`.)

Choose a manuscript target from the line beneath the panel header: a folder, the current note, the entire vault, or **Follow Radial Timeline**. Folder targets can exclude supporting notes and include or skip subfolders. If you also use [Radial Timeline](Radial-Timeline-Integration), following its active book is optional. **Follow Radial Timeline** lists your books and shows which ones have an editor engagement; choosing another book switches Radial Timeline to it too. Importing and reviewing feedback works without it; the active-book pending-edits review depends on Radial Timeline.

<p align="center"><img src="images/manuscript-target.png" alt="Manuscript target dialog with A folder selected: the Book folder, Include subfolders on, a Reconnect option for a moved or renamed manuscript, Book/Research excluded, and a preview of 6 eligible notes" width="520"></p>

## Commands

Editorialist registers these commands in the command palette:

| Command | What it does |
|---|---|
| **Open today** | Opens Today in the sidebar: your editor engagement, the session to do now, the rest of today, what is coming up, and the active book's [edit grid](Line-Edits#the-edit-grid) |
| **Open review launcher** | Opens the launcher modal to import feedback or start a pending-edits review |
| **Open editor engagement** | Opens [Editor Engagement](Editor-Engagement), with dates, milestones, history, and a revision schedule |
| **Open author planner** | Opens [Author Planner](Author-Planner) for vault-wide writing goals and schedules |
| **Open editorial project in sidebar** | Opens the active book’s engagement in the sidebar |
| **Open line edits** | Opens [Line edits](Line-Edits) in the sidebar |
| **Open editorialisms** | Opens the [Editorialisms Panel](Editorialisms-Panel) in the sidebar |
| **Open pending edits** | Opens the [Pending Edits](Pending-Edits) panel in the sidebar |
| **Review pending edits in active book** | Starts the pending-edits review flow across the active Radial Timeline book |
| **Clear feedback from scenes** | For earlier imports still in your scenes. Removes the feedback of the current pass, or of all remaining passes in the book, and keeps manuscript changes and recorded decisions. If a finished pass came from a person, Editorialist asks once more before clearing it. The round itself carries on |
| **Write your response to the editor** | Opens the response window for a person's pass: replies to comments and reasons for kept changes, saved as a Word letter or into the editor's own Word file |
| **Anchor selection to editorialism directive** | Links selected prose to a checklist item |
| **Go to next unprocessed anchor** | Opens the next unfinished passage anchor |
| **Mark anchor processed and go to next** | Records the current anchor and advances |
| **Rescan review blocks for cleanup** | Re-scans scene notes for review blocks that are ready to be cleaned up |
| **Copy selection to cut file** | Copies selected text to the scene's cut file without changing the manuscript |
| **Insert author query** | Inserts a `%%query: …%%` marker at the cursor so your next review answers it |
| **Write your response to the editor** | Opens the response window for a pass from a person: reply to their comments and say why you kept changes, then save it into a copy of their Word file or as a letter |

Editorialist ships **no default hotkeys** — assign your own under **Settings → Hotkeys** if you want them.

## Four workflows

Editorialist handles four kinds of work, the same four the Line edits view's **How Editorialist works** section describes:

- **Imported pass:** notes from a human reader or AI editor, saved in a separate review file. Accept, reject, or rewrite each suggestion, then archive the pass.
- **Editorialisms:** a long-form checklist of directives pinned to the passages they concern, kept permanently as its own document in the Editorialist folder. Each scene shows the directives that apply there as you review.
- **Pending edits:** the notes in each scene's **Pending Edits** property, the revision notes you keep with Radial Timeline, worked scene by scene across the active book.
- **Contributor directory:** see which readers, editors, and AI models give the most useful feedback, under **Settings → Contributors**.

The [Revision Plan](Revision-Plan) schedules the first three together against your deadline and shows progress across the whole book.

## Your first review pass

A five-minute walkthrough of the core loop:

### 1. Copy the template

Run **Open review launcher** and, under **1 Send your scenes out**, click **Copy instructions for AI**. **What's included** shows the format. This copies the review format, the Editorialism file format, and the scenes of your manuscript target — their scene IDs, or note names for notes without IDs — to the clipboard.

<p align="center"><img src="images/panel-import.png" alt="The review launcher: Your editor's Word file with Choose Word file first, then Or work with an AI with two numbered steps: Send your scenes out, with the scene choice and Prepare for AI, and Bring the notes back, with Paste AI feedback" width="560"></p>

### 2. Get suggestions

The formatting instructions are written for an AI — a human reviewer never works from them directly.

**AI review:** paste the instructions into your AI conversation along with the prose to review. The AI replies with a [pass](Importing-Reviews#format-a--the-pass).

**Human feedback:** your editor or beta reader works however they naturally work — margin notes on a printed page, comments in a document, an email. Collect their notes in whatever form they arrive (a photo of the handwritten page, the electronic doc) and hand them to an AI along with the formatting instructions. The AI shapes everything into a properly formatted pass for Editorialist, with your human reviewer credited as the contributor.

**Word file with tracked changes:** if your copy editor or line editor returns a .docx with tracked changes, skip the AI entirely. The launcher's first card, **Your editor's Word file**, has a **Choose Word file…** button: pick the file and its changes come straight in. See [Word files with tracked changes](Importing-Reviews#word-files-with-tracked-changes).

For a normal review, you want a **pass**. It contains scene-targeted suggestions. An **Editorialism** is different: it is a separate structural checklist for broad guidance that spans scenes or the whole manuscript.

### 3. Import the feedback

Copy the reviewer's reply and run **Open review launcher** again. The launcher detects the feedback on your clipboard — the launcher imports directly when placement is clear, or shows which scenes would receive the feedback when entries need attention. Unplaced entries are flagged before you import the placed work. (If detection misses, choose **Paste AI feedback**; validation runs as you paste.) Editorialist saves the review in your vault, separate from your scenes. **Nothing has been applied to your prose yet.**

### 4. Work through the pass

[Line edits](Line-Edits) walks you through the pass: each suggestion is highlighted in the editor with a toolbar — apply it, reject it, rewrite it yourself, defer it for later, or back the text up to a cut file first. It advances scene by scene through the pass.

### 5. Finish

When every suggestion is resolved, the pass completes and is recorded: per-scene polish state, contributor stats, and revision history all update. For a pass from a person, the completion card leads with **Write your response to** your editor: reply to their comments and say why you kept any change, then save it into a copy of their Word file (see [Responding to your editor](Importing-Reviews#responding-to-your-editor)). Write it before you archive or clean the pass, because the response is built from that feedback. To put a finished pass away, run **Archive or restore a separate review** from the command palette. For earlier imports still in your scenes, choose **Clean N resolved passes…** in the panel's **…** menu. The **Core** settings tab shows your progress across the whole book — see the [Settings Reference](Settings-Reference).

## Plan your revision

Run **Open editor engagement** and choose **Open schedule** under **Next up**. If you haven’t set up an engagement, the schedule is already visible. **Add work from this book** opens on an empty plan. Choose **+** beside an item to add it yourself or **Auto-plan all N open items** to spread the work across your working days. Expand **Book progress** to see how much you’ve finished.

For one editor's larger handoff, import line-level work as passes and structural tasks as Editorialisms. Open **… → Editorial deliveries** to add a return deadline. A named editor's line edits can join the delivery automatically. Select individual files under **Related Editorialisms (optional)** if you want to include them. Choose **Plan this delivery** to preview a schedule for just that handoff, using your working capacity and preferred preset. The [Revision Plan](Revision-Plan) page explains triage, estimates, locks, and sessions.

## Plan your own goals

Run **Open author planner**, choose **Add goal**, and give your goal a target date and a completion description. Optionally give it a number of words to write in a folder, link a document, or follow a Radial Timeline book-stage target. Choose **Fill my days** to plan sessions for your goals, and for what is due to an editor, against the hours you have. See [Author Planner](Author-Planner).

To track an editor’s agreed dates before feedback arrives, choose **Create engagement** in [Editor Engagement](Editor-Engagement). Add the documents you will send, your tasks, and shared milestones, then record each send and other activity as the collaboration progresses.

## Where things live in your vault

| Path | What it is |
|---|---|
| Editorialist/Reviews | One file per imported pass. [Move earlier reviews](Importing-Reviews#move-earlier-imports-once-per-book) |
| Each scene's **Pending Edits** property | [Pending edits](Pending-Edits), shared with Radial Timeline |
| `Editorialist/Engagement history/` | Optional archived copies of explicitly selected reference files |
| `Editorialist/<Book>/` | [Editorialism](Editorialisms-Panel) structural guidance documents, kept permanently |
| `Editorialist/Word files/` | A copy of each Word file you import, so your replies can go back into it |
| `Editorialist/Responses/` | Your responses to editors, as Word files |
| `Editorialist/Backups/` | Backups saved from **Settings → Contributors** |
| `<book-source-folder>/Cut/` | Per-scene cut files (default location; [configurable](Settings-Reference#configuration-tab)) |

Engagement records, author goals, delivery records, revision plans, and plan progress live in Editorialist’s plugin data; they reference these source files without replacing them.
