<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/EricRhysTaylor/Editorialist/main/logo.png">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/EricRhysTaylor/Editorialist/main/logo-light.png">
    <!-- Fallback img is the WHITE logo: renderers that ignore <picture> (e.g. the
         community.obsidian.md listing page, which is dark-themed) show this one. -->
    <img src="https://raw.githubusercontent.com/EricRhysTaylor/Editorialist/main/logo.png" alt="Editorialist Logo" width="300" style="border-radius: 0;">
  </picture>
</p>
<p align="center" style="font-family: sans-serif; font-size: 26px; margin-top: 12px; margin-bottom: 4px;">
  <span style="font-weight: 100; letter-spacing: 10px;">Editorialist</span>
</p>
<p align="center" style="font-family: sans-serif; font-size: 16px; margin-top: 0; margin-bottom: 10px;">
  by Eric Rhys Taylor
</p>

## What it does

Editorialist turns outside feedback into a controlled revision workflow inside Obsidian. An editor's Word file with tracked changes and comments comes in directly, with no AI. Other feedback arrives as passes in Editorialist's format, packaged by an AI: either the AI's own review, or a human editor's or beta reader's notes that an AI has converted. Editorialist saves each pass in its own review file, matches suggestions conservatively against your scenes, and lets you accept, reject, rewrite, defer, or archive each change. Long-form editorial agendas become Editorialisms, checklists pinned to the passages they concern, and **Editor engagement** schedules all of it, along with your own pending edits, against your deadline while tracking progress across the whole book.

Version **3.8.0** works with Radial Timeline’s Writing Studio. Notes you mark in a review pass arrive as an Editorialism, each on its scene, and an editor’s Word replies come in beside the notes they answer.

Version **3.4.0** puts every round of edits on one grid of dots, scene by scene: copy edits, editorial-pass edits, Editorialism directives and pending edits, on **Today** under **Edits in** *(book)* and in each panel. The grid keeps each edit after you clean its scene; when a round is finished, the **…** rounds menu offers **Start a new round** or **Archive this round and start a new one**, with the totals kept under **Earlier rounds**. Hover a dot for a card with the edit, and hold Shift over it to light its scene on Radial Timeline's timeline, Timetable and canvases. Today also keeps your editor engagement and its bar in view until your question window closes.

Version **3.3.0** rebuilt **Editor engagement** around what you send: each document records when you sent it and keeps a copy of the file, the whole engagement sits on one bar from your preparation to your questions, and work due to your editor is planned to be ready a set number of days early. It also introduced the edit grid in Line edits, a clearer response window, and Editorialist's main settings in Obsidian's settings search.

Version **3.2.0** brought every book onto **Today**, naming the book on each session, and let **Follow Radial Timeline** switch between your books from Editorialist.

Version **3.1.0** added a complete workflow that needs no AI. An editor's Word file comes in with its tracked changes and comments, a scene's small copy edits can be accepted as one ticked list, and your replies and your reasons for the changes you kept go back into a copy of their own Word file. [Working with a Copy Editor](https://docs.radialtimeline.com/editorialist/Working-with-a-Copy-Editor/) walks the round trip step by step. It also added **Today**, which opens on the session to do now, the rest of the day, what is coming up, and your goals under way. Writing goals can count words written in a folder, and engagement documents can carry a word limit. **Editor engagement** keeps an editor’s agreed dates, milestones, tasks, references, and activity history together; **Author planner** gives your own writing goals a vault-wide home, optionally sharing publishing-stage target dates with Radial Timeline.

<p align="center"><img src="wiki/images/line-edits-copy-edits.png" alt="Line edits showing an editor's small copy edits in one scene as a ticked list, with Accept 3 ticked and Reject 1 unticked" width="460"> <img src="wiki/images/response-window.png" alt="Response to Morgan Lee window with a reply to a comment, a reason for a change kept as written, and Save in their file" width="460"></p>

Read the [user manual](https://docs.radialtimeline.com/editorialist/), including [Word files with tracked changes](https://docs.radialtimeline.com/editorialist/Importing-Reviews/#word-files-with-tracked-changes), [Responding to your editor](https://docs.radialtimeline.com/editorialist/Importing-Reviews/#responding-to-your-editor), [Editor Engagement](https://docs.radialtimeline.com/editorialist/Editor-Engagement/) and [Author Planner](https://docs.radialtimeline.com/editorialist/Author-Planner/).

## Watch

[![Obsidian Writers: Turn Your Editor's Notes Into a Revision Schedule (Editorialist, Volume 9)](https://i.ytimg.com/vi/uoGUkF6RQ2E/maxresdefault.jpg)](https://youtu.be/uoGUkF6RQ2E)

An editor's round from start to finish: the notes come in, the AI you choose formats them, Editorialist plans the revision against your deadline, and every decision stays yours. Part of the series on the [Radial Timeline YouTube channel](https://www.youtube.com/@RadialTimeline).

## How it works

- In the review launcher, choose your editor's Word file with tracked changes, or copy the instructions for AI, send them with the prose or notes you want reviewed, then paste the formatted response back into Editorialist.
- A **pass** is one person's or one AI's go-through of your manuscript: the set of changes to review (line edits, cuts, moves, condenses, expands, and memos), from the Word file's tracked changes and comments or from the AI's formatted response.
- A **round** is one stretch of revision, from when you start until you archive it and start fresh. A round can hold several passes.
- Each imported pass has a separate review file in your vault. To move older imports, see [Moving reviews](https://github.com/EricRhysTaylor/editorialist/wiki/Importing-Reviews#move-earlier-imports-once-per-book). Nothing is applied to the prose until you act on a suggestion.
- The Line edits view walks those suggestions scene by scene and records contributor stats, revision history, and per-scene progress as you finish. A scene's small copy edits show as one ticked list to accept together, with **Undo all**.
- For a pass from a person, **Reply** answers their comments and **Say why you kept it** explains a change you kept. **Write your response** saves those answers into a copy of the editor's Word file, as replies to their comments, or as a separate letter.
- When a suggestion bears on other scenes, the selected suggestion card shows them under **Across scenes**; **Open beside** opens that scene in a side pane without losing your place.
- **Manuscript targeting** works independently: choose a folder, pin one note, select the whole vault, or follow Radial Timeline, which lists your books and switches both plugins to the one you choose. Folder targets support exclusions and optional subfolders; the current target stays visible beneath the panel header. Known folder renames carry saved work with them; use **Reconnect…** in the target selector to review a missing folder’s replacement or update a standalone manuscript name. Existing destination records are retained and never silently combined.
- **Editorialisms** are separate structural checklist files under `Editorialist/<Book>/`; use them for broader guidance that spans scenes or the whole manuscript. A directive can carry **anchors** — verbatim fragments pinning it to the passages it is actually about, so a manuscript-wide note becomes a short route through the prose instead of a hunt. Anchors are jump targets only; nothing is ever applied for you.
- A directive that asks for a choice shows **Decision needed**: record the answer once with **Decide**, or write your own question with **Ask a question…**. Each Editorialism's **Hand off to AI** card copies one prompt covering every unfinished directive you have decided or questioned; the edits and answers come back through Import as a pass.
- An **editorial delivery** groups one editor's handoff (its passes and Editorialism files, received date, and return deadline) so you can track and plan it as a unit.
- **Editor engagement** records the editor’s start and return dates, questions window, the documents you send and when you sent them, tasks, shared milestones, and sent/received activity, and shows the whole engagement on one bar, from your preparation to your questions. File exchange stays in your collaboration; records describe what you record locally. Its schedule puts passes, directives, and pending edits in one queue against your deadline and daily capacity, and plans work due to your editor to be ready a set number of days early. **Auto-plan** spreads every open item in the book across your working days, and the progress card counts finished work across the whole book, planned or not.
- Maintenance actions can clean review blocks or reset history, and bulk actions ask for confirmation.

## How feedback gets in

Editorialist does not write feedback and never calls an AI itself. Feedback reaches it in one of two ways.

**Your editor's Word file.** In the review launcher, choose the Word file your editor returned. Each tracked change becomes a line edit to accept or reject, their comments come with it, and no AI is involved.

**Through an AI.** Any other feedback reaches Editorialist in its review format, and packaging feedback into that format is an AI's job:

1. Copy the instructions for AI from the review launcher.
2. Give them to the AI you choose, along with the scenes to review, or along with a human editor's or beta reader's notes for the AI to convert.
3. Paste the AI's formatted reply back into Editorialist's import.

It's a format, and a suitably capable AI can follow it; smaller local models may not. Editorialist makes no network calls and holds no API keys.

From there, Editorialist runs the workflow: it matches each suggestion to its passage, walks you through accepting, rejecting, or rewriting them scene by scene, tracks editorialism directives and your decisions, and schedules the work against your deadline.

## Commands

- `Open today` — opens Today: the scheduled session to work on now, the rest of today, what is coming up, and your goals under way, across all your books. Each session names its book, and **Start** switches to it. The Ed ribbon icon opens it too, and the panel shows it the first time Obsidian starts each day.
- `Move review batches out of scenes` — preview the move for the selected book, back up the affected scenes and move verified imports into separate review files.
- `Archive or restore a separate review` — hide or show an imported pass without changing your scenes.
- `Open review launcher` — opens the launcher modal to import feedback or start pending-edits review.
- `Open line edits` — opens the line edits panel (the passes under review in each scene) for the active note.
- `Open editorialisms` — opens the Editorialisms panel for structural guidance documents.
- `Open editor engagement` — orders mixed revision work and plans author estimates against daily capacity and a deadline.
- `Open author planner` — vault-wide writing goals on one page, with your days drawn as squares. **Fill my days** plans your goals and what is due to your editor together, against one set of weekly hours.
- `Open editorial project in sidebar` — opens the active book's engagement in the sidebar. Use **Create engagement** to record agreed dates, the documents you send, tasks, shared milestones, and editorial activity history.
- `Open pending edits` — opens the Pending edits panel for author notes and Inquiry follow-ups.
- `Review pending edits in active book` — starts the pending-edits review flow across the active book.
- `Clear feedback from scenes` — for earlier imports still in your scenes. It removes the feedback of the current pass, or of all remaining passes in the book, and keeps your manuscript edits and decisions. If a finished pass came from a person, Editorialist asks once more before clearing it. Unfinished feedback is marked ended early; the round itself carries on, and no archive is created.
- `Rescan review blocks for cleanup` — re-scans scene notes for review blocks ready to be cleaned.
- `Copy selection to cut file` — copies the selected text into the scene's cut file without changing the manuscript. Also available from the editor right-click menu when text is selected.
- `Write your response to the editor` — opens the response window for a pass from a person: reply to their comments, say why you kept changes, then save it into a copy of their Word file or as a letter.
- `Insert author query` — drops a `%%query: …%%` marker into the scene at the cursor (hidden in reading view), so your next review — your editor's or an AI's — answers it in a `QUERY` block. Markers written as `%%ai: …%%` before 3.0.0 still work. Also available from the editor right-click menu.
- `Anchor selection to editorialism directive` — pins the selected passage to an Editorialism directive so you can jump straight back to it later. Also available from the editor right-click menu.
- `Go to next unprocessed anchor` — opens the next anchored passage in the active Editorialism, across scenes.
- `Mark anchor processed and go to next` — records the current anchored passage as handled and advances.

Editorialist ships no default hotkeys. Assign your own from Obsidian's hotkey settings.

## License

You can use Editorialist for free in your personal, educational, or professional creative work. You own what you write and can publish, license, and sell it.

You may fork this repository on GitHub and [submit a pull request](CONTRIBUTING.md). You need written permission from Eric Rhys Taylor to redistribute the plugin, publish a separate edition, sell or host the software, or use it to build a competing product.

See the [Editorialist Source-Available License](LICENSE) and [NOTICE](NOTICE) for full terms.

<p align="center">
  <a href="https://github.com/EricRhysTaylor/Editorialist/stargazers" target="_blank" rel="noopener"><img src="https://img.shields.io/github/stars/EricRhysTaylor/Editorialist?colorA=363a4f&colorB=e0ac00&style=for-the-badge" alt="GitHub star count"></a>
  <a href="https://obsidian.md/plugins?id=editorialist" target="_blank" rel="noopener"><img src="https://img.shields.io/badge/dynamic/json?url=https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugin-stats.json&query=$.editorialist.downloads&label=Downloads&style=for-the-badge&colorA=363a4f&colorB=d53984" alt="Plugin Downloads"/></a>
  <a href="https://github.com/EricRhysTaylor/Editorialist/blob/main/LICENSE" target="_blank" rel="noopener"><img src="https://img.shields.io/static/v1.svg?style=for-the-badge&label=LICENSE&message=SOURCE-AVAILABLE&colorA=363a4f&colorB=b7bdf8" alt="Source-Available License"/></a>
  <br/>
  <a href="https://github.com/EricRhysTaylor/Editorialist/issues?q=is%3Aissue+is%3Aopen+label%3Aenhancement" target="_blank" rel="noopener"><img src="https://img.shields.io/github/issues/EricRhysTaylor/Editorialist/enhancement?colorA=363a4f&colorB=00bfa5&style=for-the-badge&label=enhancements" alt="Open enhancements on GitHub"></a>
  <a href="https://github.com/EricRhysTaylor/Editorialist/issues?q=is%3Aclosed+label%3Aenhancement" target="_blank" rel="noopener"><img src="https://img.shields.io/github/issues-closed/EricRhysTaylor/Editorialist/enhancement?colorA=363a4f&colorB=4a90e2&style=for-the-badge&label=closed%20enhancements" alt="Closed enhancements on GitHub"></a>
  <a href="https://github.com/EricRhysTaylor/Editorialist/issues?q=is%3Aissue+is%3Aopen+label%3Abug" target="_blank" rel="noopener"><img src="https://img.shields.io/github/issues/EricRhysTaylor/Editorialist/bug?colorA=363a4f&colorB=e93147&style=for-the-badge&label=bugs" alt="Open bugs on GitHub"></a>
</p>
