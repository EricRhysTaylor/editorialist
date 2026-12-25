/** What writing an open note's text needs of Obsidian's editor. Positions are the editor's own. */
export interface OpenNoteEditor {
	getValue(): string;
	offsetToPos(offset: number): unknown;
	replaceRange(replacement: string, from: unknown, to: unknown): void;
}

/**
 * Makes an open note read `text`, changing only the stretch that differs.
 *
 * Obsidian's `setValue` replaces the whole text as one change. The editor then
 * moves a selection that sat inside the note to cover all of it: its start goes
 * to the end of the new text and its end to the start. A card that was shown or
 * accepted leaves its words selected, so the whole scene ended up selected, one
 * key press from being replaced. With only the changed stretch replaced, the
 * cursor and any selection outside it stay where they were.
 */
export function writeOpenNote(editor: OpenNoteEditor, text: string): void {
	const current = editor.getValue();
	const shorter = Math.min(current.length, text.length);
	let start = 0;
	while (start < shorter && current[start] === text[start]) start++;
	let end = 0;
	while (end < shorter - start && current[current.length - 1 - end] === text[text.length - 1 - end]) end++;
	if (start + end === current.length && current.length === text.length) return;
	editor.replaceRange(text.slice(start, text.length - end), editor.offsetToPos(start), editor.offsetToPos(current.length - end));
}
