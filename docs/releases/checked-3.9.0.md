# Editorialist 3.9.0 verification

Compared with 3.8.1 on December 25, 2026. All hands-on checks used Obsidian Test and disposable copies. Picture numbers refer to Command Center, Agent Runs, 2026-12-24 Plugin release prep, Editorialist pictures. New panel captures and verification logs are in Agent Runs, 2026-12-25 Dispatch releases.

## Visible changes

- **Line edits.** The old Pending card used a yellow background around the entire suggestion. Compare scene 35 in the new instrument panel (390-line-edits.png) and the move in scene 37 (390-move.png). Both show the action and its source. In the copy of Pride & Prejudice, Replace showed the original and revision, Move showed the destination with Jump, and Cut at 320 pixels described both removing and saving the passage without horizontal overflow. See Line-Edits in the wiki. The separate Line edits review covers narrow and light panels, advisory edits and the cut file.
- **Clear feedback from scenes.** Compare 16–18 and 24. The confirmation identifies what is being removed. Text below an indented closing fence survives. On the combined build, clearing two blocks kept the prose between them and after the second block. Both selection directions and a caret stayed on the same text. A single Undo restored the complete note in each case. See Settings-Reference and Line-Edits.
- **Commands, passes and tabs.** See 12, 15 and 30 for Recent passes, the three renamed commands, and the planner beside a scene with a different view in the sidebar. The command IDs keep the hotkeys.
- **Decisions and import.** Compare 14 on 3.8.1 with 19–23 and 26–27. Check accepted wording after a restart, nearby edits, undo and importing a typed block. Regression tests cover failed saves and book switches. In the combined build, Apply all on two proposals for the same addition left one copy and one unresolved suggestion. Two different additions landed in order.
- **Preparing AI material.** See 09–11 and 28–29. An opening letter and dialogue after a one-word line could be prepared. The ambiguous comment between numbers stopped the scene. This can also stop a legitimate comment. The author must check the percent signs.

## One-way doors

One-way doors: author-files. Eric approved 3.9.0 on December 25 with the redesign and manuscript protections. Clearing feedback changes selected scene notes. A failed import save attempts to restore the typed block. Cleanup must preserve decisions for the active book before removing feedback. If a cleanup would span books, work on one book at a time. A comparison with 3.8.1 confirms that existing decision keys can already contain whole suggestions, including full original and proposed wording and the reason. The additional recovery excerpt can include 200 characters before the edit and 200 after, plus up to 40 on either side, at most 480 per recovery record. A pure insertion can keep alternate context on each side but has no old passage. The limit does not cap the full wording in the decision key. Plugin data and backups in Editorialist/Backups can both contain these passages, including on devices that sync them. The wiki and release notes now describe this and the possibility that restoring a changed block fails.

Check additions manually if the same passage should appear twice. An edited passage may no longer be recognizable. Applying a suggestion across a private comment can be refused even if its card looked ready. When preparing material for AI, ambiguous marks stop the scene. No public manuscript or live AI request was used in these checks.

## Review and build

- Claude and Gemini cleared #64 at 0c40030. Gemini reviewed the visuals separately. Two fresh Claude checks cleared #65 at 664b855, including the earlier #59 and #60 changes.
- A fresh Claude review of 3.8.1 through 28c6f40 found no release blockers. The follow-up corrected two Apply all problems and added a notice when saving decisions fails. Codex checked the merged behavior in Obsidian Test, including the rapid Apply all examples above.
- The combined 3.9.0 release checks passed at 7dabdda with the version metadata applied. 5,712 tests passed and two were skipped. Both feature branches passed all five GitHub checks.
- Obsidian Community scan on 8206ebf73bb60771860a023cbe08a4ef6e55b404, December 25, 2026. Completed with the existing license warning only. The dependency check passed.

## Publication from the reviewed version commit

No 3.9.0 tag or draft existed at the December 25 pre-merge check. The version files are committed here on the task branch to comply with the rule against committing on main. Do not run the version bump again. After merge, verify the merged tree equals this package and the release is still absent. Tag the merge commit as 3.9.0 and push that new tag without moving an existing tag. Create the draft from the external release notes with gh release create 3.9.0 --verify-tag --draft, then run the release-build workflow for that tag. Verify the three attestations and assets before publishing and compare the public downloads afterwards. Publish the matching wiki and request the directory scan.
