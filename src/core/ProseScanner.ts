import { checkComments, UNCLOSED_COMMENT, type Removed } from "./CommentCheck";

export const UNPAIRED_FENCE = "Check the review block or code fence before preparing this scene.";

const BLANK = /^[ \t]*$/;
const NEVER = /(?!)/;
const FENCE = /^(\x60{3,}|~{3,})(.*)$/;
const LIST_MARKER = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/;
const LIST_LINE = /^[ \t]*(?:>[ \t]*)*(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const SCENE_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A fence that starts on the line of a quote or list marker.
const MARKED_FENCE = /^(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)+(?:\x60{3,}(?=[^\x60]*$)|~{3,})/;
const FENCE_IN_COMMENT = /\n[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:\x60{3,}|~{3,})/;
const QUOTE_LINE = /^( {0,3}> ?)(.*)$/;
// The lines that open an HTML block, each with the line that ends it (CommonMark 4.6).
const HTML_BLOCKS: [RegExp, RegExp][] = [
	[/^<(?:pre|script|style|textarea)(?=[ \t>]|$)/i, /<\/(?:pre|script|style|textarea)>/i],
	[/^<\?/, /\?>/],
	[/^<!\[CDATA\[/, /\]\]>/],
	[/^<![a-z]/i, />/],
	[/^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \t]|\/?>|$)/i, BLANK],
];
// Any other tag opens one only when it is alone on its line, and never inside a paragraph.
const LONE_TAG = /^<(?:[a-z][a-z0-9-]*(?:[ \t]+[a-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>\x60]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?|\/[a-z][a-z0-9-]*[ \t]*)>[ \t]*$/i;
const RAW_CLOSER = /^<\/(?:pre|script|style|textarea)[ \t]*>/i;
// Lines that are not surely the text of a paragraph.
const NOT_TEXT = /^(?:#{1,6}(?:[ \t]|$)|[=-]+[ \t]*$|>|\[|<[!?]|%%)/;

/** A list item that may still be open. Its text starts at `column`; `unsure` when Markdown's reading depends on more than this scan knows. */
interface ListItem { column: number; unsure: boolean }

/** An open HTML block: Markdown reads nothing inside it. `sure` is false when the line may be plain text instead. */
interface HtmlBlock { end: RegExp; column: number; sure: boolean }
/** What the line before was: surely a paragraph's text, surely not, or not known. */
type Before = "text" | "none" | "maybe";

/**
 * Where a line of a quote sits: the quote marks before it, the column its text is
 * measured from, and where it starts from there: -1 when a tab after the mark also
 * stands for the mark's own space.
 */
interface QuotedLine { marks: string; origin: number; start: number }
const UNQUOTED: QuotedLine = { marks: "", origin: 0, start: 0 };

/** The column a run of spaces and tabs ends at, starting from `column`. Tab stops count from the start of the line, `origin` columns earlier. */
function columnAfter(space: string, column: number, origin: number): number {
	for (const char of space) column = char === "\t" ? column + 4 - (column + origin) % 4 : column + 1;
	return column;
}
function leadingSpace(text: string): string { return /^[ \t]*/.exec(text)![0]; }

function htmlBlockEnd(body: string): RegExp | undefined { return HTML_BLOCKS.find(([start]) => start.test(body))?.[1]; }

/** The HTML block that `lines` may leave open, given one that may be open before them. */
function maybeOpen(lines: string[], before?: RegExp): HtmlBlock | null {
	const ends = new Set(before ? [before] : []);
	for (const line of lines) {
		for (const end of ends) if (end.test(line)) ends.delete(end);
		const body = line.replace(/^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*/, "");
		const end = htmlBlockEnd(body) ?? (LONE_TAG.test(body) ? BLANK : undefined);
		if (end && !end.test(body)) ends.add(end);
	}
	const [end] = ends;
	return end ? { end: ends.size > 1 ? NEVER : end, column: 0, sure: false } : null;
}

/** The list items that may be open after a comment that ran on over `lines`, which Markdown may read as text. In a quote a tab can be as narrow as a space. */
function afterComment(items: ListItem[], lines: string[], quoted: boolean): ListItem[] {
	const text = lines.filter((line) => !BLANK.test(line));
	const shallowest = Math.min(...text.map(leadingSpace).map((space) => quoted ? space.length : columnAfter(space, 0, 0)));
	const open = items.map((item) => item.column <= shallowest ? item : { ...item, unsure: true });
	if (text.some((line) => LIST_LINE.test(line))) open.push({ column: 1, unsure: true });
	return open;
}

interface CommentOpener { index: number; mark: "%%" | "<!--" }

/** Finds comment openers in order, searching each part of the text once. */
function commentOpeners(text: string): (from: number) => CommentOpener | null {
	const opener = /%%|<!--/g;
	let next: CommentOpener | null = { index: -1, mark: "%%" };
	return (from) => {
		if (next && next.index < from) {
			opener.lastIndex = from;
			const found = opener.exec(text);
			next = found && { index: found.index, mark: found[0] === "%%" ? "%%" : "<!--" };
		}
		return next;
	};
}

/**
 * Removes comments and fenced blocks in one pass, so neither can change how the
 * other is read: a comment inside a fence is code, and a fence inside a comment
 * is part of the comment. Fences are measured from their list item, as Markdown
 * does, and a quote with a fence in it is read as a text of its own. `onComment` gets each comment and where it was in the text that is left. Where the pass cannot tell what a fence belongs to, it stops.
 */
export function removeCommentsAndFences(text: string, onFence: (block: string, language: string) => void, onComment: (comment: string, at: number) => void): string {
	return scan(text, onFence, onComment, null);
}

/** `quote` holds each line's place in the quote being read, by where the line starts in `text`. */
function scan(text: string, onFence: (block: string, language: string) => void, onComment: (comment: string, at: number) => void, quote: Map<number, QuotedLine> | null): string {
	const placeOf = (start: number): QuotedLine => quote?.get(start) ?? UNQUOTED;
	const lineEnd = (from: number): number => { const end = text.indexOf("\n", from); return end === -1 ? text.length : end; };
	let out = "";
	let items: ListItem[] = [];
	let before: Before = "none";
	let html: HtmlBlock | null = null;
	const openerFrom = commentOpeners(text);
	let fence: { start: number; run: string; language: string; column: number } | null = null;
	let at = 0;
	// A quote is read from its first line, and may go on until a blank line.
	let inQuote = false;
	const removed: Removed[] = [];
	while (at < text.length) {
		const end = lineEnd(at);
		const line = text.slice(at, end);
		const space = leadingSpace(line);
		const rest = line.slice(space.length);
		const { marks, origin, start: lineStart } = placeOf(at);
		const indent = columnAfter(space, lineStart, origin);
		const mark = FENCE.exec(rest);

		if (fence) {
			if (rest && indent < fence.column) throw new Error(UNPAIRED_FENCE);
			if (mark && indent - fence.column <= 3 && mark[1]!.startsWith(fence.run) && BLANK.test(mark[2]!)) {
				onFence(text.slice(fence.start, end), fence.language);
				removed.push({ start: fence.start, end, mark: "block" });
				fence = null;
				before = "none";
				inQuote = false;
				out += marks.trimEnd() + "\n";
			}
			at = end + 1;
			continue;
		}
		// A block in a list item ends with the item.
		if (html?.sure && rest && indent < html.column) html = null;
		const inHtml: HtmlBlock | null = html;
		if (html?.end.test(line)) html = null;
		if (!rest) {
			out += (quote ? marks + line : "") + "\n";
			before = "none";
			inQuote = false;
			at = end + 1;
			continue;
		}

		const inside = items.filter((item) => item.column <= indent);
		let base = Math.max(0, ...inside.map((item) => item.column));
		let unsure = inside.some((item) => item.unsure);
		if (mark) {
			const inlineCode = mark[1]!.startsWith("\x60") && mark[2]!.includes("\x60");
			if (inHtml || unsure || inlineCode || indent - base > 3) throw new Error(UNPAIRED_FENCE);
			items = inside;
			fence = { start: at, run: mark[1]!, language: mark[2]!, column: base };
			at = end + 1;
			continue;
		}
		const quoteStarts = !inQuote && !inHtml && !inside.length && QUOTE_LINE.test(line);
		inQuote ||= rest.startsWith(">");
		if (quoteStarts) {
			const lines: string[] = [];
			const places = new Map<number, QuotedLine>();
			let quoteEnd = at;
			let start = 0;
			for (let found = QUOTE_LINE.exec(line); found; found = quoteEnd < text.length ? QUOTE_LINE.exec(text.slice(quoteEnd, lineEnd(quoteEnd))) : null) {
				const place = placeOf(quoteEnd);
				const tab = found[2]!.startsWith("\t") && !found[1]!.endsWith(" ");
				places.set(start, { marks: place.marks + found[1]!, origin: place.origin + place.start + found[1]!.length + (tab ? 1 : 0), start: tab ? -1 : 0 });
				lines.push(found[2]!);
				start += found[2]!.length + 1;
				quoteEnd = lineEnd(quoteEnd) + 1;
			}
			const quoted = lines.join("\n");
			if (FENCE_IN_COMMENT.test("\n" + quoted)) {
				const kept = out.length;
				out += scan(quoted, onFence, (comment, place) => onComment(comment, kept + place), places);
				removed.push({ start: at, end: quoteEnd, mark: "block" });
				items = [];
				before = "maybe";
				at = quoteEnd;
				continue;
			}
		}
		if (MARKED_FENCE.test(rest)) throw new Error(UNPAIRED_FENCE);

		let after: Before = "none";
		let surelyHtml: boolean = inHtml?.sure ?? false;
		if (!surelyHtml) {
			// Text straight after text can belong to a list item it is not indented under.
			const textBefore: boolean = before === "text";
			const afterText: boolean = before !== "none";
			const shallow = indent - base <= 3;
			const startsBlock = shallow && (rest.startsWith(">") || SCENE_BREAK.test(rest) || LIST_MARKER.test(rest) || (!inHtml && !!htmlBlockEnd(rest)));
			const ended = items.filter((item) => item.column > indent);
			items = startsBlock || !afterText ? inside : items.map((item) => item.column <= indent ? item : { ...item, unsure: true });
			unsure ||= !!inHtml;
			let body = rest;
			let column = indent;
			let first = true;
			for (let marker = LIST_MARKER.exec(body); marker && !SCENE_BREAK.test(body); marker = LIST_MARKER.exec(body)) {
				const afterMarker = body.slice(marker[0].length);
				const gap = leadingSpace(afterMarker);
				const markerEnd = column + marker[0].length;
				const textColumn = columnAfter(gap, markerEnd, origin);
				const odd = gap.length === afterMarker.length || textColumn - markerEnd > 4;
				// Only a list starting at 1 can begin straight after a paragraph.
				const maybeText: boolean = first && afterText && (ended.length ? ended.some((item) => item.unsure) : marker[1] !== undefined && Number(marker[1]) !== 1);
				unsure ||= odd || maybeText || column - base > 3;
				base = odd ? markerEnd + 1 : textColumn;
				items.push({ column: base, unsure });
				body = afterMarker.slice(gap.length);
				column = textColumn;
				first = false;
				if (odd) break;
			}

			const blockEnd = htmlBlockEnd(body);
			const loneTag = !blockEnd && LONE_TAG.test(body);
			// Markdown programs differ on a lone tag that goes on a list item's text outside the item.
			const continues: boolean = first && textBefore && !(loneTag && ended.length);
			if (!inHtml && (blockEnd || (loneTag && !continues)) && (unsure || !first || shallow)) {
				surelyHtml = !unsure && (!!blockEnd || ((!first || before === "none") && !RAW_CLOSER.test(body)));
				const end = blockEnd ?? BLANK;
				if (!end.test(body)) html = { end, column: base, sure: surelyHtml };
			}
			const plain: boolean = !NOT_TEXT.test(body) && !SCENE_BREAK.test(body) && (continues || (!unsure && (!first || shallow)));
			if (!surelyHtml) after = plain && !inHtml && !html ? "text" : "maybe";
		}

		out += marks;
		let from = at;
		let stop = end;
		for (let open = openerFrom(from); open && open.index < stop; open = openerFrom(from)) {
			// Markdown ends these two at once. A later "-->" says otherwise, so only the author knows where the comment ends.
			if (/^<!---?>/.test(text.slice(open.index, open.index + 6))) throw new Error(UNCLOSED_COMMENT);
			const closing = open.mark === "%%" ? "%%" : "-->";
			const found = text.indexOf(closing, open.index + open.mark.length);
			if (found === -1) throw new Error(UNCLOSED_COMMENT);
			const close = found + closing.length;
			const comment = text.slice(open.index, close);
			removed.push({ start: open.index, end: close, mark: open.mark });
			if (comment.includes("\n")) {
				stop = lineEnd(close);
				const lines = text.slice(lineEnd(open.index) + 1, stop).split("\n");
				inQuote ||= lines.some((inner) => /^[ \t]*>/.test(inner));
				if (html && surelyHtml) {
					if (FENCE_IN_COMMENT.test(comment)) throw new Error(UNPAIRED_FENCE);
					// The block reads on through the comment, unless a line in it ends the block.
					const { end: blockEnd, column } = html;
					let next = lineEnd(open.index) + 1;
					const ends = lines.findIndex((inner) => {
						const place = placeOf(next);
						next += inner.length + 1;
						return blockEnd.test(inner) || (!BLANK.test(inner) && columnAfter(leadingSpace(inner), place.start, place.origin) < column);
					});
					if (ends !== -1) {
						const markdown = lines.slice(blockEnd.test(lines[ends]!) ? ends + 1 : ends);
						html = maybeOpen(markdown);
						if (markdown.length) {
							items = afterComment(items, markdown, !!quote);
							after = "maybe";
						}
					}
				} else {
					// Only a comment that starts its own line outside a list surely runs on over fences.
					const block = !inHtml && !html && !items.length && indent <= 3 && open.index === at + space.length;
					if (!block) {
						if (FENCE_IN_COMMENT.test(comment)) throw new Error(UNPAIRED_FENCE);
						items = afterComment(items, lines, !!quote);
						// To Markdown an HTML line can cut such a comment short, and hide the fences after it.
						html = maybeOpen(lines, html?.end);
					}
					after = "maybe";
				}
			}
			out += text.slice(from, open.index);
			onComment(comment, out.length);
			from = close;
		}
		out += text.slice(from, stop) + "\n";
		before = after;
		at = stop + 1;
	}
	if (fence) throw new Error(UNPAIRED_FENCE);
	checkComments(text, removed);
	return out;
}
