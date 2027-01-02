# Editorialist 3.10.1

Checked against 3.10.0 on January 1, 2027, in Obsidian Test on copies of demo vaults.

## Checked in Obsidian Test

- **Deleted and cut scenes.** A pass with a deleted scene and a cut scene finished, and reopened when the cut scene came back. See #83, second run.
- **Your own properties.** Tests only: src/services/ReviewWorkflowService.finish.test.ts.
- **Changed scene IDs.** IDs changed and put back: the notice named the note and the ID, and the feedback came back. See #83, first run.
- **Reused scene IDs.** A reviewed scene given a deleted scene's ID showed none of that scene's feedback. See #83, runs 2 to 4. On the release build a reviewed scene was also moved onto another reviewed scene's place outside Obsidian. The notice named both scenes, and the feedback of both came back when they were put back. All three notes used matched their originals. Pictures 5a and 5b in Command Center/Agent Runs/2027-01-01 Radial Timeline 9.8.0 release/checks.
- **Copies made by sync.** An extra file in a review's folder. See #83, first run.
- **Two devices.** Two saved moves that disagree, staged on one computer. See #83, fourth run.
- **Cleaning one book.** Both buttons, in two manuscripts: only the active one was cleared. See #83, third run.
- **Reset all history.** With a review's folder missing, and with files that changed during the reset. See #83, runs 1 to 3.
- **Prepare for AI.** Refused, with the line named. See #83, first run.
- **New name, old setting.** The renamed command, its confirmation and a real move. See #78.

## One-way doors

One-way doors: author files. Editorialist writes to fewer notes than 3.10.0 does. **Finish pass** and **Next scene** leave `editorial` and `Editorialist` alone unless Editorialist wrote them, and write no revision counts when a scene of the pass was deleted or cut. Both clean-ups check each scene again right before they change it. One new write, in `Editorialist/Reviews` only: when two devices recorded different moves and the author then renames the note that is left, its new place is saved as a small file in the review's `events` folder.

## Review

Reviewed by: a fresh Claude review of everything from 3.10.0 to fec6a2e. It found two cases of feedback on the wrong scene or hidden without a reason. Both are repaired here, and the repair has its own reviews. One smaller finding is listed for the next round. Each change also had its own Claude and Codex reviews.

Not tested: two real computers with Obsidian Sync; Windows; a real editor's Word file in this release.
