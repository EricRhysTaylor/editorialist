import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { writeOpenNote } from "./OpenNoteText";

const BLOCK = "```editorialist-review\nReviewer: Test\nBatchId: b1\nImportedBy: Editorialist\n=== EDIT ===\nOriginal: She smiled.\nRevised: She grinned.\n```";
const PROSE = "She smiled. He left.";
const NOTE = `${PROSE}\n\n${BLOCK}\n`;

// An open note in Obsidian's editor, which is CodeMirror, with the author's selection.
function open(text: string, anchor: number, head = anchor) {
	let state = EditorState.create({ doc: text, selection: EditorSelection.range(anchor, head) });
	const change = (from: number, to: number, insert: string) => { state = state.update({ changes: { from, to, insert } }).state; };
	return {
		getValue: () => state.doc.toString(),
		// As Obsidian does it: the whole text in one change.
		setValue: (next: string) => change(0, state.doc.length, next),
		offsetToPos: (offset: number) => offset,
		replaceRange: (next: string, from: number, to: number) => change(from, to, next),
		transaction: ({ changes }: { changes: { from: number; to: number; text: string }[] }) => {
			state = state.update({ changes: changes.map(({ from, to, text }) => ({ from, to, insert: text })) }).state;
		},
		selection: () => [state.selection.main.anchor, state.selection.main.head],
	};
}

describe("writeOpenNote", () => {
	it.each([[4, 12], [12, 4], [7, 7]])("preserves a selection between two removed blocks and on rollback (%i to %i)", (anchor, head) => {
		const start = BLOCK + "\n\n";
		const full = start + NOTE;
		const editor = open(full, start.length + anchor, start.length + head);
		writeOpenNote(editor, "\n\n" + PROSE + "\n\n");
		expect(editor.getValue()).toBe("\n\n" + PROSE + "\n\n");
		expect(editor.selection()).toEqual([2 + anchor, 2 + head]);
		writeOpenNote(editor, full);
		expect(editor.selection()).toEqual([start.length + anchor, start.length + head]);
	});

	// Why no open note is written with setValue.
	it("is needed because setValue leaves the whole note selected when words in it were selected", () => {
		const editor = open(NOTE, 12, 20);
		editor.setValue(`${PROSE}\n`);
		expect(editor.selection()).toEqual([PROSE.length + 1, 0]);
	});

	it.each([
		["selected words", 12, 20],
		["words selected backwards", 20, 12],
		["the first words, selected", 0, 11],
		["the cursor in the text", 5, 5],
		["the cursor at the start", 0, 0],
		["the cursor at the end of the prose", PROSE.length, PROSE.length],
	])("leaves %s as they were when a review block under them goes", (_name, anchor, head) => {
		const editor = open(NOTE, anchor, head);
		writeOpenNote(editor, `${PROSE}\n`);
		expect(editor.getValue()).toBe(`${PROSE}\n`);
		expect(editor.selection()).toEqual([anchor, head]);
	});

	it.each([
		["a block comes in under the prose", PROSE, `${PROSE}\n\n${BLOCK}\n`],
		["a block gets its pass", `${PROSE}\n\n${BLOCK}\n`, `${PROSE}\n\n${BLOCK.replace("BatchId: b1", "BatchId: b7")}\n`],
		["the prose before the selection changes", `He sat. ${PROSE}`, `He sat down. ${PROSE}`],
	])("keeps the same words selected when %s", (_name, before, after) => {
		const at = before.indexOf("He left.");
		const editor = open(before, at, at + 8);
		writeOpenNote(editor, after);
		expect(editor.getValue()).toBe(after);
		const [anchor, head] = editor.selection();
		expect(after.slice(anchor, head)).toBe("He left.");
	});

	// The author's own selection of everything, or of a stretch that reaches into what goes, is cut to what stays.
	it.each([
		["a selection that runs into the block", 12, NOTE.length - 2, [12, PROSE.length + 1]],
		["a selection inside the block", PROSE.length + 6, PROSE.length + 12, [PROSE.length + 1, PROSE.length + 1]],
	])("keeps %s inside what is left", (_name, anchor, head, expected) => {
		const editor = open(NOTE, anchor, head);
		writeOpenNote(editor, `${PROSE}\n`);
		expect(editor.selection()).toEqual(expected);
	});

	it("changes nothing when the note already reads so", () => {
		const editor = open(NOTE, 12, 20);
		const replaceRange = editor.replaceRange;
		let calls = 0;
		editor.replaceRange = (...args) => { calls++; replaceRange(...args); };
		writeOpenNote(editor, NOTE);
		expect(calls).toBe(0);
		expect(editor.selection()).toEqual([12, 20]);
	});

	it.each([
		["text that repeats around the change", "ab ab ab", "ab ab"],
		["text added in the middle", "abab", "ababab"],
		["all of it", "one", "two"],
		["nothing left", "one", ""],
		["from nothing", "", "one"],
	])("writes %s right", (_name, before, after) => {
		const editor = open(before, 0);
		writeOpenNote(editor, after);
		expect(editor.getValue()).toBe(after);
	});
});
