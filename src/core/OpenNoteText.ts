import { extractReviewBlocks } from "./ReviewBlockFormat";

interface Change<Pos> {
	from: Pos;
	to: Pos;
	text: string;
}

export interface OpenNoteEditor<Pos = unknown> {
	getValue(): string;
	offsetToPos(offset: number): Pos;
	replaceRange(replacement: string, from: NoInfer<Pos>, to: NoInfer<Pos>): void;
	transaction?(tx: { changes: Change<NoInfer<Pos>>[] }): void;
}

// Preserve the prose between blocks as anchors, also when undo restores the
// blocks. Never match a sentence inside the feedback that quotes it.
function proseAnchors(before: string, after: string) {
	const removing = before.length >= after.length;
	const [longer, shorter] = removing ? [before, after] : [after, before];
	const blocks = extractReviewBlocks(longer);
	const anchors: { from: number; to: number; length: number }[] = [];
	if (blocks.length < 2) return anchors;
	const retained = extractReviewBlocks(shorter);
	const prefix = longer.slice(0, blocks[0]?.startOffset).trimEnd();
	let offset = shorter.startsWith(prefix) ? prefix.length : 0;
	for (let i = 1; i < blocks.length; i++) {
		const left = blocks[i - 1], right = blocks[i];
		if (!left || !right) continue;
		const gap = longer.slice(left.endOffset, right.startOffset);
		const prose = gap.trim();
		if (!prose) continue;
		const at = left.endOffset + gap.indexOf(prose);
		let match = shorter.indexOf(prose, offset);
		for (const block of retained) {
			if (match < 0 || match + prose.length <= block.startOffset) break;
			if (match < block.endOffset) match = shorter.indexOf(prose, block.endOffset);
		}
		if (match < 0) continue;
		anchors.push({ from: removing ? at : match, to: removing ? match : at, length: prose.length });
		offset = match + prose.length;
	}
	return anchors;
}

/** One editor transaction. A selection in unchanged prose must survive clearing several passes. */
export function writeOpenNote<Pos>(editor: OpenNoteEditor<Pos>, text: string): void {
	const current = editor.getValue();
	if (current === text) return;
	const anchors = proseAnchors(current, text);
	anchors.push({ from: current.length, to: text.length, length: 0 });
	const changes: Change<Pos>[] = [];
	let oldStart = 0, newStart = 0;
	for (const { from, to, length } of anchors) {
		let oldEnd = from, newEnd = to;
		while (oldStart < oldEnd && newStart < newEnd && current[oldStart] === text[newStart]) { oldStart++; newStart++; }
		while (oldStart < oldEnd && newStart < newEnd && current[oldEnd - 1] === text[newEnd - 1]) { oldEnd--; newEnd--; }
		if (oldStart !== oldEnd || newStart !== newEnd) {
			changes.push({ from: editor.offsetToPos(oldStart), to: editor.offsetToPos(oldEnd), text: text.slice(newStart, newEnd) });
		}
		oldStart = from + length;
		newStart = to + length;
	}
	if (editor.transaction && changes.length > 1) editor.transaction({ changes });
	else for (const change of changes.reverse()) editor.replaceRange(change.text, change.from, change.to);
}
