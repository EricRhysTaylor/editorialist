import { REVIEW_BLOCK_FENCE } from "./ReviewBlockFormat";
import { findMemoHeading, findReviewSection, holdsProperties } from "./PrivateSections";
import { UNCLOSED_COMMENT } from "./CommentCheck";
import { removeCommentsAndFences, UNPAIRED_FENCE } from "./ProseScanner";
import { noteHasAuthorQueryMarker } from "./AuthorQueryMarker";
import type { ReviewTemplateContext } from "./ReviewTemplate";

export interface ReviewSource {
	path: string;
	title: string;
	sceneId?: string;
	note: string;
}

export interface ReviewFile {
	name: string;
	content: string;
	words: number;
	omittedBlocks: number;
	context: ReviewTemplateContext;
}

const NOT_IN_TEXT = "Select a passage in the scene text and try again.";
const NO_TEXT = "No manuscript text found.";
const UNSURE_PROPERTIES = "Check the closing line of the note properties.";
// A link that goes nowhere, whose title is a comment: [//]: # (a note). The title ends its line, and
// can run on to the end of the paragraph.
const BREAK = String.raw`[ \t]*\n[ \t>]*`;
// Between angle brackets the address can hold spaces, as DEFINITION below reads it.
const LINK_START = String.raw`(?:\[[^[\]\n]+\]:(?:${BREAK}|[ \t]*)(?:#|<#?>)|\[(?://|comment)\]:(?:${BREAK}|[ \t]*)(?:<(?:\\.|[^<>\\\n])*>|[^\s"'(]\S*))`;
const linkTitle = (open: string, close: string): string =>
	String.raw`${open}(?:.*|[^${open}${close}\n]*(?:\n(?![ \t]*\n)[^${open}${close}\n]*)+)${close}`;
const LINK_TITLES = [linkTitle('"', '"'), linkTitle("'", "'"), linkTitle("\\(", "\\)")].join("|");
// A title on the next line ends at its first closing mark. With words after speech there, as in
// "Go," she said, the line is prose.
const nextTitle = (open: string, close: string): string =>
	String.raw`${open}(?:\\[^\n]|[^\\${open}${close}\n]|\n(?![ \t]*\n))*${close}`;
const NEXT_QUOTE = nextTitle('"', '"') + "|" + nextTitle("'", "'");
const NEXT_TITLES = NEXT_QUOTE + "|" + nextTitle("\\(", "\\)");
const MARKS = String.raw`(?:[ \t]*(?:>|[-+*](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)))*`;
const LINK_COMMENT = new RegExp(String.raw`^(${MARKS})[ \t]*${LINK_START}(?:[ \t]+(?:${LINK_TITLES})|${BREAK}(?:${NEXT_TITLES}))[ \t]*$`, "gim");
const OPEN_LINK_COMMENT = new RegExp(String.raw`${LINK_START}(?:[ \t]+|${BREAK}(?!(?:${NEXT_QUOTE})(?<=[,.?!…—-]["'])[ \t]+["'“‘*_]*[a-z\u00c0-\u1fff\u2c00-\ud7ff]))["'(]`, "i");
const LINE_MARKS = new RegExp("^" + MARKS);
const LIST_MARK = /^(?:[-+*]|(\d{1,9})[.)])(?:[ \t]+|$)/;
const HEADING_OR_BREAK = /^(?:#{1,6}(?:[ \t].*)?|([-*_])(?:[ \t]*\1){2,})[ \t]*$/;
const DEFINITION = /^\[(?!\^)(?=[^\]]*[^\s\]])[^[\]\\\n]+\]:\s*(<(?:\\.|[^<>\\\n])*>|[^\s<]\S*)(?:\s+(\S[^]*))?$/;
/**
 * Whether `text` is a link's definition from its first mark to its last. Obsidian shows anything else as text.
 * In a comment, a title can hold its own marks in pairs, as in `(a (b) c)` or `"She said "no" here"`.
 */
function isDefinition(text: string, comment = false): boolean {
	const [, address = "", title] = DEFINITION.exec(text.trimEnd()) ?? [];
	if (!address) return false;
	if (!address.startsWith("<")) {
		let depth = 0;
		for (const [each] of address.matchAll(/\\.|[()]/g)) if ((depth += each === "(" ? 1 : each === ")" ? -1 : 0) < 0) return false;
		if (depth) return false;
	}
	if (title === undefined) return true;
	const open = title[0]!;
	const close = open === "(" ? ")" : open;
	if (!/["'(]/.test(open)) return false;
	let depth = 1;
	for (let at = 1; at < title.length; at++) {
		const each = title[at]!;
		if (each === "\\") at++;
		else if (each === open || each === close) {
			const opens = open === "(" ? each === "(" : /\s/.test(title[at - 1]!);
			// "didn't" holds no mark, as far as the author of a comment is concerned.
			if (comment && !opens && open === "'" && /[\p{L}\p{N}]/u.test(title[at + 1] ?? "")) continue;
			// A quote's last mark closes it. A bracket closes only with its own.
			depth += opens && (open === "(" || at < title.length - 1) ? 1 : -1;
			if (!depth) return at === title.length - 1;
			if (!comment) return false;
		}
	}
	return false;
}
const widthOf = (space: string): number => space.replace(/\t/g, "    ").length;

/**
 * Whether the line that starts at `at` goes on with a paragraph, or is far enough in to be code. A link can't
 * start there, so Obsidian shows the line as text. The lines are read from the last blank line on, or from `linkEnd`, where the last link
 * comment that did start a block ends.
 */
function isInParagraph(text: string, at: number, linkEnd: number): boolean {
	let from = at;
	while (from > 0 && from - 1 !== linkEnd) {
		const start = text.lastIndexOf("\n", from - 2) + 1;
		if (!text.slice(start, from).trim()) break;
		from = start;
	}
	const end = text.indexOf("\n", at);
	const lines = text.slice(from, end === -1 ? text.length : end).split("\n");
	let open = false;
	let depth = 0;
	// The column that the text of the list item, or of the first line, starts at.
	let column = 0;
	let inList = false;
	for (const [index, line] of lines.entries()) {
		const marks = LINE_MARKS.exec(line)![0];
		const quote = /^(?:[ \t]*>)*/.exec(line)![0];
		const body = quote ? line.slice(quote.length).replace(/^ /, "") : line;
		const indent = widthOf(/^[ \t]*/.exec(body)![0]);
		const content = body.trimStart();
		const deeper = marks.split(">").length - 1;
		if (index === 0) column = indent > 3 ? indent : 0;
		// Whether a quote in a list item can start here depends on the item's own mark. Only the author knows.
		if (open && /[-+*.)][ \t]*>/.test(marks)) return true;
		if (deeper > depth && open) {
			// Four spaces in, a quote mark after a paragraph is text too.
			if (quote && widthOf(/^[ \t]*/.exec(line)![0]) - column > 3) {
				if (index === lines.length - 1) return true;
				continue;
			}
			open = false;
			if (quote) {
				inList = false;
				column = indent > 3 ? indent : 0;
			}
		}
		// A line with fewer quote marks can still go on with the quote's paragraph.
		const lazy: boolean = open && (deeper < depth || indent < column);
		if (!open || deeper > depth) depth = deeper;
		// Four spaces in from where a block could start, a line after a paragraph goes on with it.
		const far = open && indent - (indent < column ? 0 : column) > 3;
		const base = inList && indent >= column ? column : 0;
		const mark = HEADING_OR_BREAK.test(content) ? null : LIST_MARK.exec(content);
		const item = mark && (!open || (!far && content.length > mark[0].length
			&& (mark[1] === undefined || Number(mark[1]) === 1 || (inList && indent < column))));
		if (item) {
			open = false;
			inList = true;
			column = indent + widthOf(mark[0]);
		}
		// After a blank line, only the author knows whether an indented line belongs to a list item above.
		if (index === lines.length - 1) return open || indent - base > 3 || (quote && widthOf(/^[ \t]*/.exec(line)![0]) > 3) || (line.slice(0, line.indexOf("[")).match(/(?<=[-+*.)>])[ \t]+/g) ?? []).some((gap) => widthOf(gap) > 4);
		const rest = item ? line.slice(marks.length).trim() : content;
		if (!open && !item && indent < column) {
			column = 0;
			inList = false;
		}
		if (!rest) open = false;
		else if (far) continue;
		else if (HEADING_OR_BREAK.test(rest)) open = false;
		// A line under a paragraph makes it a heading. On its own, or under a list item, it is text.
		else if (/^(?:=+|-+)[ \t]*$/.test(rest)) open = !open || lazy;
		else if (!isDefinition(rest)) open = true;
	}
	return open;
}

/** Whether a link comment's later lines could end it, or start a block of their own: a blank line in a quote, a quote, a list, a heading, a break or HTML. */
function runsIntoBlock(match: string): boolean {
	const [first = "", ...rest] = match.split("\n");
	const depth = LINE_MARKS.exec(first)![0].split(">").length;
	return rest.some((line) => {
		const quote = /^[ \t>]*/.exec(line)![0];
		const content = line.slice(quote.length);
		return !content.trim() || quote.split(">").length !== depth || LIST_MARK.test(content) || HEADING_OR_BREAK.test(content) || /^(?:=+[ \t]*$|<[a-z/!?])/i.test(content);
	});
}

/**
 * Takes what `pattern` finds out of `text`, and drops the questions in it. `questions` holds where each one was.
 * With `holdsEnd`, a question right after a match belongs to it.
 */
function cut(
	text: string, pattern: RegExp, questions: Question[], keep: (match: string, marks: string, at: number) => string, holdsEnd = false,
): string {
	const cuts: { at: number; end: number; length: number }[] = [];
	const left = text.replace(pattern, (match: string, ...rest: unknown[]) => {
		const at = rest.find((each) => typeof each === "number")!;
		const kept = keep(match, typeof rest[0] === "string" ? rest[0] : "", at);
		cuts.push({ at, end: at + match.length, length: match.length - kept.length });
		return kept;
	});
	for (const question of questions) {
		const { at } = question;
		if (cuts.some((each) => each.at < at && (holdsEnd ? at <= each.end : at < each.end))) question.at = -1;
		else for (const each of cuts) if (each.end <= at) question.at -= each.length;
	}
	return left;
}

const shorten = (line: string): string => line.length > 80 ? line.slice(0, 79).trimEnd() + "…" : line;

/** An author's question to the reviewer, and where it was in the text. */
interface Question { text: string; at: number }

export function reviewProse(raw: string): string {
	return extractProse(raw, false).text;
}

function extractProse(raw: string, passage: boolean) {
	let omittedBlocks = 0;
	const questions: Question[] = [];
	let afterHeader = false;
	let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (!passage && /^---[ \t]*\n/.test(text)) {
		const header = /^---[ \t]*\n[\s\S]*?^---[ \t]*(?:\n|$)/m.exec(text);
		// Obsidian does not end the properties at a line of dots, so what follows one may still be properties.
		if (!header || /^\.\.\.[ \t]*$/m.test(header[0])) throw new Error(UNSURE_PROPERTIES);
		text = text.slice(header[0].length);
		afterHeader = true;
	}
	// Remove private annotations before parsing review syntax. Never expand embeds.
	text = removeCommentsAndFences(text, (block, language) => {
		// Older reviews can also be wrapped in an unlabelled Markdown fence.
		if (language.trim().toLowerCase() !== REVIEW_BLOCK_FENCE && findReviewSection(block) === undefined) omittedBlocks++;
	}, (comment, at) => {
		if (comment.startsWith("%%") && noteHasAuthorQueryMarker(comment)) questions.push({ text: comment, at });
	});
	text = cut(text, /!\[\[[^\]\n]*\]\]/g, questions, () => "");
	let linkEnd = -1;
	const whole = text;
	text = cut(whole, LINK_COMMENT, questions, (match, marks, at) => {
		// Obsidian shows this line, but it is written as a comment. Only the author knows which it is.
		if (!isDefinition(match.slice(marks.length).replace(/\n[ \t>]*/g, "\n").trimStart(), true) || isInParagraph(whole, at, linkEnd) || runsIntoBlock(match)) throw new Error(UNCLOSED_COMMENT);
		linkEnd = at + match.length;
		return marks;
	}, true);
	if (OPEN_LINK_COMMENT.test(text)) throw new Error(UNCLOSED_COMMENT);
	if (holdsProperties(text, afterHeader)) throw new Error(UNSURE_PROPERTIES);
	// Nothing marks where a review without a fence ends, so its text can't be told from the scene's.
	const reviewLine = findReviewSection(text) ?? findMemoHeading(text) ?? /^[ \t]*ImportedBy:\s*Editorialist.*/im.exec(text)?.[0];
	if (reviewLine !== undefined) throw new Error(`This line looks like part of a review block: “${shorten(reviewLine.trim())}”. Remove the whole block, or reword the line if it is your prose.`);
	if (/^[ \t]*(?:\x60{3,}|~{3,})/m.test(text)) throw new Error(UNPAIRED_FENCE);
	return { text: text.replace(/\n{3,}/g, "\n\n").trim(), omittedBlocks, questions: questions.filter(({ at }) => at !== -1).map((question) => question.text) };
}

/** The text of `selection`, checked against the whole `note` it was selected in. */
function extractPassage(note: string, selection: string) {
	const clean = extractProse(note, false);
	// A selection can begin at a scene break. Only the full note can have properties.
	const part = extractProse(selection, true);
	// Reject selections inside private sections that lack their own delimiters.
	if (!clean.text.includes(part.text)) throw new Error(NOT_IN_TEXT);
	return { ...part, noteQuestions: clean.questions };
}

/** The selected passage as the copied instructions can hold it: its text as in a prepared file, and the author's questions to the reviewer. */
export function reviewPassage(title: string, note: string, selection: string): { text: string; omittedBlocks: number } {
	try {
		const part = extractPassage(note, selection);
		const { questions } = part;
		if (!questions.every(question => part.noteQuestions.includes(question))) throw new Error(NOT_IN_TEXT);
		if (!part.text && !questions.length) throw new Error(NO_TEXT);
		return { text: questions.join("") + part.text, omittedBlocks: part.omittedBlocks };
	} catch (error) {
		throw sceneError(title, error);
	}
}

function sceneError(title: string, error: unknown): Error {
	return new Error("“" + title + "” — " + (error instanceof Error ? error.message : "Could not read this scene."));
}

export function reviewContext(book: string, sources: ReviewSource[]): ReviewTemplateContext {
	const sceneIds: { id: string; title: string }[] = [];
	const noteNames: string[] = [];
	for (const source of sources) {
		if (source.sceneId) sceneIds.push({ id: source.sceneId, title: source.title });
		else noteNames.push(source.note);
	}
	const only = sources.length === 1 ? sources[0] : undefined;
	return { bookLabel: book, sceneIds, noteNames, activeSceneId: only?.sceneId,
		activeNoteName: only && !only.sceneId ? only.note : undefined };
}

export async function buildReviewFile(
	book: string, sources: ReviewSource[], read: (source: ReviewSource) => Promise<string>, selection?: string,
): Promise<ReviewFile> {
	if (!sources.length || (selection !== undefined && sources.length !== 1)) throw new Error("Choose the scenes to review.");
	const ids = new Set<string>();
	for (const source of sources) {
		if (!source.sceneId) continue;
		const id = source.sceneId.toLowerCase();
		if (ids.has(id)) throw new Error("Two scenes share an ID. Check " + source.title + " before exporting.");
		ids.add(id);
	}
	const parts: string[] = [];
	let words = 0;
	let omittedBlocks = 0;
	for (const source of sources) {
		let body: string;
		try {
			const note = await read(source);
			const part = selection === undefined ? extractProse(note, false) : extractPassage(note, selection);
			body = part.text;
			if (!body) throw new Error(NO_TEXT);
			omittedBlocks += part.omittedBlocks;
		} catch (error) {
			throw sceneError(source.title, error);
		}
		words += body.split(/\s+/u).length;
		const route = source.sceneId ? "SceneId: " + source.sceneId : "Note: " + source.note;
		parts.push("## " + source.title + "\n\n" + route + "\n\n" + body);
	}
	const label = sources.length === 1 ? sources[0]!.title : book;
	const stem = label.replace(/[\\/:*?"<>|]/g, "-").replace(/^[. ]+/, "").slice(0, 64).trim() || "Manuscript";
	const name = stem + (selection === undefined ? " — Review.md" : " — Passage.md");
	return { name, content: parts.join("\n\n") + "\n", words, omittedBlocks, context: reviewContext(book, sources) };
}
