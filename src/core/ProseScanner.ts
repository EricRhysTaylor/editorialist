export const UNPAIRED_FENCE = "Check the review block or code fence before preparing this scene.";

const BLANK = /^[ \t]*$/;
const FENCE = /^(\x60{3,}|~{3,})(.*)$/;
const LIST_MARKER = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/;
const SCENE_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A fence that starts on the line of a quote or list marker.
const MARKED_FENCE = /^(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)+(?:\x60{3,}(?=[^\x60]*$)|~{3,})/;
const FENCE_IN_COMMENT = /\n[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:\x60{3,}|~{3,})/;
const HTML_TAG = /^<(\/?[a-z][a-z0-9-]*)(?=[ \t/>]|$)/i;
const RAW_HTML = /^(?:pre|script|style|textarea)$/i;
const RAW_HTML_END = /<\/(?:pre|script|style|textarea)>/i;

/** A list item that may still be open. Its text starts at `column`; `unsure` when Markdown's reading depends on more than this scan knows. */
interface ListItem { column: number; unsure: boolean }

/** The column a run of spaces and tabs ends at, starting from `column`. */
function columnAfter(space: string, column: number): number {
	for (const char of space) column = char === "\t" ? column + 4 - column % 4 : column + 1;
	return column;
}
function leadingSpace(text: string): string { return /^[ \t]*/.exec(text)![0]; }

/**
 * Removes comments and fenced blocks in one pass, so neither can change how the
 * other is read: a comment inside a fence is code, and a fence inside a comment
 * is part of the comment. Fences are measured from their list item, as Markdown
 * does. Where the pass cannot tell what a fence belongs to, it stops.
 */
export function removeCommentsAndFences(text: string, onFence: (block: string, language: string) => void): string {
	const lineEnd = (from: number): number => { const end = text.indexOf("\n", from); return end === -1 ? text.length : end; };
	let out = "";
	let items: ListItem[] = [];
	let afterText = false;
	let html: RegExp | null = null;
	let fence: { start: number; run: string; language: string; column: number } | null = null;
	let at = 0;
	while (at < text.length) {
		const end = lineEnd(at);
		const line = text.slice(at, end);
		const space = leadingSpace(line);
		const rest = line.slice(space.length);
		const indent = columnAfter(space, 0);
		const mark = FENCE.exec(rest);

		if (fence) {
			if (rest && indent < fence.column) throw new Error(UNPAIRED_FENCE);
			if (mark && indent - fence.column <= 3 && mark[1]!.startsWith(fence.run) && BLANK.test(mark[2]!)) {
				onFence(text.slice(fence.start, end), fence.language);
				fence = null;
				afterText = false;
				out += "\n";
			}
			at = end + 1;
			continue;
		}
		if (html && html.test(line)) html = null;
		if (!rest) {
			out += "\n";
			afterText = false;
			at = end + 1;
			continue;
		}

		const inside = items.filter((item) => item.column <= indent);
		let base = Math.max(0, ...inside.map((item) => item.column));
		let unsure = inside.some((item) => item.unsure);
		if (mark) {
			const inlineCode = mark[1]!.startsWith("\x60") && mark[2]!.includes("\x60");
			if (html || unsure || inlineCode || indent - base > 3) throw new Error(UNPAIRED_FENCE);
			items = inside;
			fence = { start: at, run: mark[1]!, language: mark[2]!, column: base };
			at = end + 1;
			continue;
		}
		if (MARKED_FENCE.test(rest)) throw new Error(UNPAIRED_FENCE);

		// Text straight after text can belong to a list item it is not indented under.
		const startsBlock = indent - base <= 3 && (rest.startsWith(">") || SCENE_BREAK.test(rest) || LIST_MARKER.test(rest));
		const ended = items.filter((item) => item.column > indent);
		items = startsBlock || !afterText ? inside : items.map((item) => item.column <= indent ? item : { ...item, unsure: true });
		let body = rest;
		let column = indent;
		let first = true;
		for (let marker = LIST_MARKER.exec(body); marker && !SCENE_BREAK.test(body); marker = LIST_MARKER.exec(body)) {
			const after = body.slice(marker[0].length);
			const gap = leadingSpace(after);
			const markerEnd = column + marker[0].length;
			const textColumn = columnAfter(gap, markerEnd);
			const odd = gap.length === after.length || textColumn - markerEnd > 4;
			// Only a list starting at 1 can begin straight after a paragraph.
			const maybeText = first && afterText && (ended.length ? ended.some((item) => item.unsure) : marker[1] !== undefined && Number(marker[1]) !== 1);
			unsure ||= odd || maybeText || column - base > 3;
			base = odd ? markerEnd + 1 : textColumn;
			items.push({ column: base, unsure });
			body = after.slice(gap.length);
			column = textColumn;
			first = false;
			if (odd) break;
		}
		const tag = HTML_TAG.exec(body);
		if (tag && !html) {
			html = RAW_HTML.test(tag[1]!) ? RAW_HTML_END : BLANK;
			if (html.test(line)) html = null;
		}

		let from = at;
		let stop = end;
		const opener = /%%|<!--/g;
		for (;;) {
			opener.lastIndex = from;
			const open = opener.exec(text);
			if (!open || open.index >= stop) break;
			const closing = open[0] === "%%" ? "%%" : "-->";
			const found = text.indexOf(closing, open.index + open[0].length);
			if (found === -1) throw new Error("Close the unfinished comment before preparing this scene.");
			const close = found + closing.length;
			const comment = text.slice(open.index, close);
			if (comment.includes("\n")) {
				// Only a comment that starts its own line outside a list surely runs on over fences.
				const block = !html && !items.length && indent <= 3 && open.index === at + space.length && !/^<!---?>/.test(comment);
				if (!block) {
					if (FENCE_IN_COMMENT.test(comment)) throw new Error(UNPAIRED_FENCE);
					items.push({ column: 1, unsure: true });
				}
				stop = lineEnd(close);
			}
			out += text.slice(from, open.index);
			from = close;
		}
		out += text.slice(from, stop) + "\n";
		afterText = true;
		at = stop + 1;
	}
	if (fence) throw new Error(UNPAIRED_FENCE);
	return out;
}
