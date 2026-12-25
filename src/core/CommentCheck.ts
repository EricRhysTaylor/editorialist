export const UNCLOSED_COMMENT = "Close the unfinished comment before preparing this scene.";
const UNSURE_COMMENT = "Editorialist can't tell where a private comment ends in this scene. Check its %% marks, then prepare it again.";

/** Text a scan leaves out: a comment, by its opening mark, or a whole block (a fence, or a quote read on its own). */
export interface Removed { start: number; end: number; mark: "%%" | "<!--" | "block" }

const TICK = "\x60";
// Any text up to the end of its paragraph.
const RUN = "(?:(?!\\n[ \\t]*\\n)[^])*?";
// Text whose characters Markdown takes as they are.
const LITERAL = [
	"\\\\[^]", // an escape
	`(?<!${TICK})(${TICK}+)(?!${TICK})${RUN}(?<!${TICK})\\1(?!${TICK})`, // code
	`\\$\\$${RUN}\\$\\$`, "\\$(?![\\s$])[^$\\n]*?(?<![\\s\\\\])\\$(?!\\d)", // math
	"\\]\\((?:[^()\\n]|\\([^()\\n]*\\))*\\)", "\\[\\[[^[\\]\\n]*\\]\\]", // where a link goes
	"<\\/?[a-z](?:\"[^\"]*\"|'[^']*'|[^<>\"'])*>", // a tag
];
const ADDRESS = "(?:\\b[a-z][a-z0-9+.-]*:\\/\\/|\\bwww\\.)[^\\s<>]+";
const BLOCK_COMMENT = /^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*%%/;
const EMPHASIS = [/\*+/g, /==/g, /~~/g, /(?<!\w)_+|_+(?!\w)/g];
// The line under a table's headings.
const TABLE = /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const hasTable = (text: string): boolean => text.split("\n").some((line) => line.includes("|") && TABLE.test(line));

/** Finds where the literal text that runs over `index` ends, reading in order from `from`, or 0 when none does. Call it with rising positions. */
function literalReader(text: string, kinds: string[]): (from: number, index: number) => number {
	const literal = new RegExp(kinds.join("|"), "gi");
	let next: { start: number; end: number } | null = { start: -1, end: 0 };
	return (from, index) => {
		let at = from;
		while (next) {
			if (next.start < at) {
				literal.lastIndex = at;
				const found = literal.exec(text);
				next = found && { start: found.index, end: found.index + found[0].length };
				if (!next) return 0;
			}
			if (next.start >= index) return 0;
			if (next.end > index) return next.end;
			at = next.end;
		}
		return 0;
	};
}

/** Whether a comment's text closes markup that `before`, the paragraph's text up to the comment, leaves open. */
function crossesMarkup(content: string, before: () => string): boolean {
	const odd = (text: string, mark: RegExp): boolean => (text.match(mark)?.length ?? 0) % 2 === 1;
	const close = content.indexOf("]");
	const open = content.indexOf("[");
	if (close !== -1 && (open === -1 || close < open) && before().lastIndexOf("[") > before().lastIndexOf("]")) return true;
	return EMPHASIS.some((mark) => odd(content, mark) && odd(before(), mark));
}

/** Whether what sits between two comments looks like the comment, and they like the text around it. */
function looksReversed(first: string, between: string, second: string): boolean {
	return between.trim() === between && ((!first && !second) || (/\s$/.test(first) && /^\s/.test(second)));
}

// What stands for other text when it is read, with what it reads as. Math, and code with a number in it,
// can always be an amount.
const READ_AS: ((text: string) => string)[] = [
	(text) => text.replace(/<!--[^]*?-->/g, " "),
	(text) => text.replace(/!\[\[[^[\]\n]*\]\]|!\[[^[\]\n]*\]\([^()\n]*\)|\[\^[^[\]\n]*\]/g, ""), // an embed, a picture, a footnote's number
	(text) => text.replace(new RegExp(LITERAL[1]!, "g"), (code) => /\p{N}/u.test(code) ? "1" : "x"),
	(text) => text.replace(new RegExp(LITERAL.slice(2, 4).join("|"), "g"), "1"),
	(text) => text.replace(/\[\[(?:[^[\]\n]*\|)?([^[\]|\n]*)\]\]/g, "$1"),
	(text) => text.replace(/\[([^[\]\n]*)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^[\]\n]*\])/g, "$1"),
	(text) => text.replace(/(?<=\p{N})(?:\s*<(su[bp])\b[^<>]*>.*?<\/\1>|<([a-z]+)\b[^<>]*>.*?<\/\2>|[\p{Lm}ªº]+)/giu, " "), // a raised letter, or a tag's text right on a number
	(text) => text.replace(new RegExp(LITERAL[6]!, "gi"), ""),
	(text) => text.replace(/&(#?)\w+;/g, (code, number: string) => number || /\d/.test(code) ? "1" : " "),
];
/**
 * Whether text reads as ending in a number, with nothing but spaces and marks after it, and no pause. The
 * signs of two percentages can pair with the marks of a comment between them, so a mark that opens after a
 * number and a later one that closes after a number are never sure.
 */
function endsInNumber(text: string): boolean {
	// A line break in a paragraph reads as a space.
	const line = text.slice(-1000).split(/\n[ \t]*\n/).pop()!.replace(/\n/g, " ");
	const read = READ_AS.reduce((left, change) => change(left), line);
	// A link or a tag that is still there was not read, so any number in it may be the amount.
	if (/\]\(|\]\[|\[\[|<\/?[a-z]/i.test(read)) return /\p{N}/u.test(line);
	// Neither a footnote or a remark in brackets, nor a mark with a name such as ^a, separates a number from its sign.
	let bare = read;
	for (let left = ""; left !== bare;) [left, bare] = [bare, bare.replace(/[([{][^()[\]{}]*[)\]}]/g, " ")];
	bare = bare.replace(/(?<!\p{L})[^\p{L}\p{N}\s.,;:!?…\p{Pd}"'“”‘’]+\p{L}[^\s]*/gu, " ");
	if (/[([{]/.test(bare)) return /\p{N}/u.test(line);
	return [read, bare].some((each) => /\p{N}[^\p{L}\p{N}.,;:!?…\p{Pd}]*$/u.test(each));
}
/** Whether a comment is a paragraph of its own, which is read right whatever came before it. */
function isAlone(text: string, item: Removed): boolean {
	return /(?:^|\n[ \t]*\n)[ \t]*$/.test(text.slice(Math.max(0, item.start - 200), item.start)) && /^[ \t]*(?:\n|$)/.test(text.slice(item.end, item.end + 200));
}

/** The text of a paragraph before `removed[index]`, without its comments. */
function keptBefore(text: string, removed: Removed[], index: number): string {
	let kept = "";
	for (let at = index; at >= 0; at--) {
		const previous = removed[at - 1];
		const paragraphs = text.slice(previous?.end ?? 0, removed[at]!.start).split(/\n[ \t]*\n/);
		kept = paragraphs[paragraphs.length - 1]! + kept;
		if (paragraphs.length > 1 || previous?.mark === "block") break;
	}
	return kept;
}

/**
 * Stops unless Markdown surely reads the comments in `text` as the scan did. `removed`
 * holds what the scan left out, in order. Obsidian's reading view and its editor
 * differ on some comments, so both readings must agree with the scan.
 */
export function checkComments(text: string, removed: Removed[]): void {
	if (removed.length && !commentsAreCertain(text, removed)) throw new Error(UNSURE_COMMENT);
}

function commentsAreCertain(text: string, removed: Removed[]): boolean {
	// Blocks end a paragraph.
	let flat = "";
	for (const item of removed) if (item.mark === "block") flat += text.slice(flat.length, item.start) + "\n".repeat(item.end - item.start);
	flat += text.slice(flat.length);
	const literalOutside = literalReader(flat, [...LITERAL, ADDRESS]);
	// An address in a comment ends with the comment.
	const literalInside = literalReader(flat, LITERAL);
	let from = 0;
	const table = hasTable(text);
	const isCertain = (index: number): boolean => {
		const content = text.slice(removed[index]!.start + 2, removed[index]!.end - 2);
		return content.includes("\n") || !((table && content.includes("|")) || crossesMarkup(content, () => keptBefore(text, removed, index)));
	};
	let previous = -1;
	let percentage = false;
	// The text up to a comment, without the comments in it.
	let line = "";
	let end = 0;
	for (const [index, item] of removed.entries()) {
		line = (line + text.slice(end, item.start)).slice(-1000);
		end = item.end;
		if (item.mark === "block") line = "";
		const literalEnd = item.mark === "block" ? 0 : item.start < from ? from : literalOutside(from, item.start);
		if (literalEnd && item.mark === "%%") return false;
		// An HTML comment that only starts in literal text has no end of its own.
		if (literalEnd && literalEnd < item.end) throw new Error(UNCLOSED_COMMENT);
		from = Math.max(item.end, literalEnd);
		if (item.mark === "block") previous = -1;
		if (item.mark !== "%%") continue;
		const content = text.slice(item.start + 2, item.end - 2);
		// "100%% sure" and "and 50%%" are percentages. "ch 12%%" can end a comment.
		if (/\d/.test(text.charAt(item.start - 1)) || (/\d$/.test(content) && /^[^\p{L}\p{N}]/u.test(content))) return false;
		if (isAlone(text, item)) percentage = false;
		percentage ||= endsInNumber(line);
		if (percentage && endsInNumber(content)) return false;
		if (content.lastIndexOf("<!--") > content.lastIndexOf("-->")) return false;
		if (literalInside(item.start + 2, item.end - 2)) return false;
		const last = removed[previous];
		const between = last ? text.slice(last.end, item.start) : "";
		if (last && between.trim() && !between.includes("\n")) {
			if (looksReversed(text.slice(last.start + 2, last.end - 2), between, content)) return false;
			if (!isCertain(previous) || !isCertain(index)) return false;
		}
		previous = index;
	}
	return linesAgree(text, removed);
}

/** Whether `removed` holds every comment found by reading each line on its own, where only a comment that starts its line runs on. */
function linesAgree(text: string, removed: Removed[]): boolean {
	let next = 0;
	const isRemoved = (start: number, end: number): boolean => {
		let left = "";
		for (let at = start; at < end;) {
			while (next < removed.length && removed[next]!.end <= at) next++;
			const item = removed[next];
			if (item && item.start <= at) {
				at = item.end;
				continue;
			}
			const stop = item ? Math.min(end, item.start) : end;
			left += text.slice(at, stop);
			at = stop;
		}
		return !left.trim();
	};
	let skip = 0;
	let at = 0;
	while (at < text.length) {
		while (skip < removed.length && removed[skip]!.end <= at) skip++;
		const item = removed[skip];
		if (item && item.start <= at && item.mark !== "%%") {
			at = item.end;
			continue;
		}
		const newline = text.indexOf("\n", at);
		const stop = newline === -1 ? text.length : newline;
		const line = text.slice(at, stop);
		const block = at === 0 || text[at - 1] === "\n" ? BLOCK_COMMENT.exec(line) : null;
		const open = at + (block?.[0].length ?? 0);
		const close = block ? text.indexOf("%%", open) : -1;
		if (close !== -1) {
			if (!isRemoved(open, close)) return false;
			at = close + 2;
			continue;
		}
		if (!block) {
			const opener = /<!--|%%/g;
			for (let found = opener.exec(line); found; found = opener.exec(line)) {
				const start = opener.lastIndex;
				const mark = found[0] === "%%" ? "%%" : "-->";
				const end = line.indexOf(mark, start);
				if (end === -1) continue;
				if (mark === "%%" && !isRemoved(at + start, at + end)) return false;
				opener.lastIndex = end + mark.length;
			}
		}
		at = stop + 1;
	}
	return true;
}
