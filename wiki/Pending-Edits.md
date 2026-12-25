Pending Edits is an Ed side-panel mode. It gathers author notes and Radial Timeline Inquiry follow-ups across the active book, then lets you review them scene by scene.

Use it when the work is already in your manuscript workflow as a pending revision note, not when an outside reviewer has supplied formatted feedback.

<p align="center"><img src="images/panel-pending-edits.png" alt="Pending edits summary with a review-all action and scene-specific revision notes" width="460"></p>

## What appears here

- Author pending-edit notes written into scene metadata.
- Radial Timeline Inquiry follow-ups attached to scenes.
- Scene-level revision notes to complete or leave queued for later.

## How it differs from the other modes

| Mode | Best for |
|---|---|
| **Editor engagement → Schedule** | Scheduling these notes alongside passes and Editorialisms; finishing a session leaves the source note intact. |
| **Line edits** | Imported passes with concrete line edits, cuts, moves, condenses, expands, `%%query: question%%` responses, and scene memos. |
| **Pending edits** | Your own queued revision notes and Radial Timeline Inquiry follow-ups across the active book. |
| **Editorialisms** | Manuscript-wide commentary and structural guidance with no line edits. |

## How to use it

1. Choose **Pending edits** from the Ed panel mode menu, or run **Review pending edits in active book**.
2. Review the active-book summary.
3. Start the full queue or choose a scene.
4. Work through each pending edit in context and record the decision.

Above the scene list, a grid shows one yellow dot for each pending edit, scene by scene. Hover a dot to read the note; click it to review that scene's pending edits. See [The edit grid](Line-Edits#the-edit-grid).

With [Radial Timeline](Radial-Timeline-Integration) installed, Editorialist uses the active book's scene list and Inquiry metadata. Without Radial Timeline, importing and reviewing feedback still works, but active-book pending-edits review depends on the Radial Timeline book context.

## The pending-edits toolbar

An **Inquiry** label identifies follow-ups from a brief. When the toolbar shows the label as a link, hover over it for a summary or select it to open the original brief. Scene links display their name or alias. The saved note keeps the original links.

Each item in the queue gets its own toolbar in the editor, titled **Pending edits**, showing the scene, whether the item is a human note or an Inquiry item, and its position in the queue (`Item n of N`).

| Action | Effect |
|---|---|
| **Previous** | Moves to the previous item in the queue |
| **Next (leave item in pending edits)** | Moves to the next item without resolving this one — it stays in the queue for later |
| **Complete and remove from pending edits** | Marks this item resolved and removes it from the queue |
| **Copy to cut file** | Copies the current Cut or Condense passage or selected text to the scene's [cut file](Settings-Reference#configuration-tab) |
| **Open cut file for this scene** (Shift + click Copy to cut file) | Opens the scene's cut file instead of archiving to it |

The distinction between **Next** and **Complete** matters: **Next** is a pass-through that keeps the item queued for a later pass, while **Complete** is the only action that resolves the item and removes it from the pending-edits queue.
