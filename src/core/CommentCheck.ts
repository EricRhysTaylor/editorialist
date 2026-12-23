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
const EMPHASIS = /\*+|==|~~|__|(?<!\w)_|_(?!\w)/g;

/** Tells whether literal text that starts at or after `from`, read in order, runs over `index`. Call it with rising positions. */
function literalReader(text: string, kinds: string[]): (from: number, index: number) => boolean {
	const literal = new RegExp(kinds.join("|"), "gi");
	let next: { start: number; end: number } | null = { start: -1, end: 0 };
	return (from, index) => {
		let at = from;
		while (next) {
			if (next.start < at) {
				literal.lastIndex = at;
				const found = literal.exec(text);
				next = found && { start: found.index, end: found.index + found[0].length };
				if (!next) return false;
			}
			if (next.start >= index) return false;
			if (next.end > index) return true;
			at = next.end;
		}
		return false;
	};
}

/** Whether a comment's text closes markup it does not open. */
function crossesMarkup(content: string): boolean {
	const close = content.indexOf("]");
	const open = content.indexOf("[");
	return content.includes("|") || (close !== -1 && (open === -1 || close < open)) || (content.match(EMPHASIS)?.length ?? 0) % 2 === 1;
}

/** Whether two comments on a line are surely the ones the author wrote, going by the text in and between them. */
function pairIsCertain(first: string, between: string, second: string): boolean {
	if (!between.trim() || between.includes("\n")) return true;
	const tight = between.trim() === between;
	if (tight && ((!first && !second) || (/\s$/.test(first) && /^\s/.test(second)))) return false;
	return ![first, second].some((content) => !content.includes("\n") && crossesMarkup(content));
}

/**
 * Whether Markdown surely reads the comments in `text` as the scan did. `removed`
 * holds what the scan left out, in order. Obsidian's reading view and its editor
 * differ on some comments, so both readings must agree with the scan.
 */
export function commentsAreCertain(text: string, removed: Removed[]): boolean {
	// Blocks end a paragraph.
	let flat = "";
	for (const item of removed) if (item.mark === "block") flat += text.slice(flat.length, item.start) + "\n".repeat(item.end - item.start);
	flat += text.slice(flat.length);
	const literalOutside = literalReader(flat, [...LITERAL, ADDRESS]);
	// An address in a comment ends with the comment.
	const literalInside = literalReader(flat, LITERAL);
	let from = 0;
	let previous: Removed | null = null;
	for (const item of removed) {
		if (item.mark !== "block" && literalOutside(from, item.start)) return false;
		from = item.end;
		if (item.mark === "block") previous = null;
		if (item.mark !== "%%") continue;
		const content = text.slice(item.start + 2, item.end - 2);
		if (content.lastIndexOf("<!--") > content.lastIndexOf("-->")) return false;
		if (literalInside(item.start + 2, item.end - 2)) return false;
		if (previous && !pairIsCertain(text.slice(previous.start + 2, previous.end - 2), text.slice(previous.end, item.start), content)) return false;
		previous = item;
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
			for (const found of line.matchAll(/<!--.*?-->|%%(.*?)%%/g)) {
				const start = at + found.index + 2;
				if (found[1] !== undefined && !isRemoved(start, start + found[1].length)) return false;
			}
		}
		at = stop + 1;
	}
	return true;
}
