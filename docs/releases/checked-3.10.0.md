# Editorialist 3.10.0

## Checked in Obsidian Test

The checks used disposable vaults. No live manuscript was migrated.

- **Moving earlier reviews.** Compare the single pass and single scene in wiki/images/release-3-10-migration.webp with the original embedded review in the Repeat copy. After the move the comment survived a restart. Running the command again found no batch to move. A new import left the scene unchanged.
- **Archive and restore.** On the repaired build, both passes reopened on the original scene. Archiving the first left one visible. Restoring it brought both back. The scene matched its original checksum after both actions.
- **Word replies.** In the Word copy test, only the first of two identical comments received the reply. Checked the exported document in Word. The two scenes and input document matched their originals after cleanup. See the Word rehearsal record in Command Center/Agent Runs/2026-12-26 Editorialist origins/Obsidian Test.txt.
- **Writing Studio.** Compared the original passage, returned Word reply and reopened AI answer in the copied book. See Command Center/Agent Runs/2026-12-25 Studio Word and AI walkthrough and the Radial Timeline 9.5.0 checklist.

## Author files

The December 26 release decision adds separate review files, the optional one-time move per book and full original scene backups in the vault to 3.10.0. It supersedes the earlier plan to defer separate storage. Private Marker tasks remain separate.

Update Editorialist on every device before your first import or move. Every new Word or pasted review goes into `Editorialist/Reviews`, even if you leave earlier reviews in your scenes. Earlier versions cannot read these files. They can contain private comments and manuscript passages and may sync to other devices.

The move saves full original scenes as JSON in `Editorialist/Review migration backups`. These private files may sync. There is no automatic restore command for them. **Save a backup** saves plugin data only. Back up the entire vault separately to include both folders.

Moving earlier reviews requires a preview and confirmation for each book. Removing the plugin does not reverse the move.

## Publication

The version is already set. Do not bump it again. Verify that the release branch includes the merged review work. Build and attest the exact release commit on GitHub. Check all three draft assets against that build. Publish the draft at that commit, verify the tag and public downloads, then merge the identical manifest update and publish the wiki. Confirm that the release commit is an ancestor of main.
