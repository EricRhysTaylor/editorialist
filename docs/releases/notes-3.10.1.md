A review no longer gets stuck on a deleted scene, an extra file or a scene renamed on two devices.

## Fixes

- **Deleted and cut scenes.** **Next scene** and **Finish pass** now skip them. Before, one deleted or cut scene stopped the whole pass.
- **Your own properties.** **Next scene** and **Finish pass** no longer replace what you wrote in a scene's `editorial` or `Editorialist` property.
- **Changed scene IDs.** When you change a reviewed scene's ID, its feedback is hidden. A notice now names the scene and the ID to put back.
- **Reused scene IDs.** If you give a reviewed scene the ID of a deleted one, it no longer shows the deleted scene's feedback.
- **Copies made by sync.** An exact copy of a review's file in `Editorialist/Reviews` no longer hides that review.
- **Two devices.** If you renamed a scene differently on two devices, its review opens again once only one note has the scene's ID.
- **Cleaning one book.** **Clean all scenes** and **Clean completed scenes** now work on the active book, even when the **Core** tab lists all books. Before, they could stop without clearing anything.
- **Reset all history.** It now works when a review's folder is missing. It tells you so before you confirm.
- **Prepare for AI.** When leftover review text in a scene stops it, the message now quotes the line to fix.
- **New name, old setting.** The command **Move review batches out of scenes** is now **Move reviews out of scenes**. The setting **Look for notes an AI wrote into a scene** is gone. It did nothing in 3.10.0.
