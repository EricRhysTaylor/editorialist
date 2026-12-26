[Radial Timeline](https://community.obsidian.md/plugins/radial-timeline) is a companion plugin for manuscript structure. Choose **Follow Radial Timeline** in the manuscript target selector to use its active book for review targeting. It lists your books, and choosing one switches both plugins to it. Today shows sessions from all your books. You can choose an independent folder or note while Radial Timeline remains enabled. Pending-edits review continues to use its active book.

The integration is optional. Editorialist works without Radial Timeline using its manuscript target selector, its own note IDs, or path-based tracking when needed. Folder targets can include subfolders and exclude supporting material.

## Studio feedback

Importing selected AI or reader replies creates a new Editorialism in your vault. Each task occupies one line. Line breaks become spaces, and symbols such as angle brackets, tag markers and web link punctuation may look different so feedback stays plain text. Open **Conversation** to read the original formatting in Studio. Imported reader replies include the reader’s handle.

## What Radial Timeline adds

| Capability | Without RT | With RT |
|---|---|---|
| Book scope | Selected folder, pinned note, or explicitly selected whole vault | Optional active-book scope for panels, inventory, and stats |
| Scene tracking | Editorialist stable note IDs, or path-based fallback | Radial Timeline scene IDs shared with manuscript exports |
| Pending edits | Active-book pending-edits review is not available | Revision notes collected across the active book |
| Scene inventory | Plain scene list | Scene status and stage glyphs when matching frontmatter exists |
| Author goals | Standalone vault-wide goals with their own dates | Optional shared publishing-stage target dates for any book; completion stays your decision |
| Review templates | Scene IDs from scoped notes when available; note names for notes without IDs | The template includes the active book's scene IDs |

See [Author Planner](Author-Planner#optional-radial-timeline-target-dates) for linked dates, stage ordering, and unavailable-link behavior.

## Writing Studio review passes

Send comments and questions from Writing Studio to an Editorialism. Each note stays with its numbered scene. If a scene has no number, Editorialist names it and stops before importing the pass. Give the scene a number or keep that note in Studio. New Editorialism titles and creation dates use local time.

Edits from Studio use the Author role for that pass, even if the same person has a different role in the contributor directory. Opening a linked edit returns to the scene’s existing tab, or opens one if needed.

### A second opinion from an AI editor

In Writing Studio, choose **Get feedback → Ask AI editor**. Check the notes to share and optionally ask the editor to focus on a concern. **Quoted passages only** is the default. **Include full selected scenes** shares the prose from the scenes containing those notes. Check the model, price estimate and text in **Preview AI request**. Expand **View full prompt and response format** to inspect the instructions as well. **Send to AI editor** starts the request.

Review each answer beside the original note. Check the replies worth keeping and choose **Import into Editorialist**. The new Editorialism credits the model and links the feedback to numbered scenes. Studio saves a copy of the selected replies and a link to the Editorialism in the book’s review file. The Editorialism stores feedback as plain text, so links, tags and checklist syntax stay inactive. Import leaves existing notes and manuscript prose intact. Your marks stay open. You can also copy selected replies. Closing the window discards unsaved replies.

### Continue a conversation

Open **Conversation** on a Writing Studio note, an imported Studio comment in Editorialist, or an AI feedback item. The discussion stays with the original passage and pass, including when the author resolves the note.

- For a human editor, import the returned Word document first. Studio links replies only when it can identify one note from the scene, quotation and original comment. Unmatched replies stay in Editorialist. **Reply in Word** opens the matching response field in Editorialist. Edit the response there. Close the response window to update Studio. Save a copy with **Save in their file** or save a letter and share it yourself.
- For an AI editor, choose **Follow up with AI** on an answer to an open note. The preview shows earlier questions and AI answers in that branch. Other branches, Word feedback and your Word drafts stay private. Import the answer to keep the follow-up in the conversation.

The conversation lives in the book’s review file. Keep both plugins current. Deleting the Studio note also removes its local conversation. Earlier imports made before conversation support have no link back to Studio.

## Availability

If Radial Timeline is missing, disabled, or has no active book, Editorialist reports that state for pending-edits review and continues with its built-in import and tracking modes. Imported passes do not require Radial Timeline.
