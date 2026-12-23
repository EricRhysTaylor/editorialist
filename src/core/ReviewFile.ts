import { REVIEW_BLOCK_FENCE } from "./ReviewBlockFormat";
import { holdsMemoHeading, holdsProperties, holdsReviewSection } from "./PrivateSections";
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
const LINK_START = String.raw`(?:\[[^[\]\n]+\]:(?:${BREAK}|[ \t]*)(?:#|<#?>)|\[(?://|comment)\]:(?:${BREAK}|[ \t]*)[^\s"'(]\S*)`;
const linkTitle = (open: string, close: string): string =>
	String.raw`${open}(?:.*|[^${open}${close}\n]*(?:\n(?![ \t]*\n)[^${open}${close}\n]*)+)${close}`;
const LINK_TITLES = [linkTitle('"', '"'), linkTitle("'", "'"), linkTitle("\\(", "\\)")].join("|");
// A title on the next line ends at its first closing mark. With words after a quote there, the line is prose.
const nextTitle = (open: string, close: string): string =>
	String.raw`${open}(?:\\[^\n]|[^\\${open}${close}\n]|\n(?![ \t]*\n))*${close}`;
const NEXT_QUOTE = nextTitle('"', '"') + "|" + nextTitle("'", "'");
const NEXT_TITLES = NEXT_QUOTE + "|" + nextTitle("\\(", "\\)");
const MARKS = String.raw`(?:[ \t]*(?:>|[-+*](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)))*`;
const LINK_COMMENT = new RegExp(String.raw`^(${MARKS})[ \t]*${LINK_START}(?:[ \t]+(?:${LINK_TITLES})|${BREAK}(?:${NEXT_TITLES}))[ \t]*$`, "gim");
const OPEN_LINK_COMMENT = new RegExp(String.raw`${LINK_START}(?:[ \t]+|${BREAK}(?!(?:${NEXT_QUOTE})[ \t]*\S))["'(]`, "i");
const LINE_MARKS = new RegExp("^" + MARKS);
// Lines that a paragraph can't go on from: a heading, the line under one, and a scene break.
const NO_PARAGRAPH = /^[ \t]*(?:#{1,6}(?:[ \t].*)?|=+|-+|([-*_])(?:[ \t]*\1){2,})[ \t]*$/;
const LINK = /^[ \t]*\[(?!\^)[^[\]\n]+\]:[ \t]*\S/;
const depthOf = (marks: string): number => marks.split(">").length;

/**
 * Whether the line that starts at `at`, after `marks`, goes on with a paragraph. A link can't start there, so
 * Obsidian shows the line as text. `linkEnd` is where the last link comment that did start a block ends.
 */
function isInParagraph(text: string, at: number, marks: string, linkEnd: number): boolean {
	if (/[^>\s]/.test(marks)) return false;
	for (let end = at - 1; end >= 0 && end !== linkEnd;) {
		const start = text.lastIndexOf("\n", end - 1) + 1;
		const line = text.slice(start, end);
		const before = LINE_MARKS.exec(line)![0];
		const rest = line.slice(before.length);
		if (!rest.trim() || depthOf(before) < depthOf(marks) || NO_PARAGRAPH.test(rest)) return false;
		// One link can follow another, so what counts is the line before them.
		if (!LINK.test(rest)) return true;
		if (/[^>\s]/.test(before)) return false;
		end = start - 1;
	}
	return false;
}

export function reviewProse(raw: string): string {
	return extractProse(raw, false).text;
}

function extractProse(raw: string, passage: boolean) {
	let omittedBlocks = 0;
	const comments: string[] = [];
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
		if (language.trim().toLowerCase() !== REVIEW_BLOCK_FENCE && !holdsReviewSection(block)) omittedBlocks++;
	}, (comment) => comments.push(comment)).replace(/!\[\[[^\]\n]*\]\]/g, "");
	let linkEnd = -1;
	text = text.replace(LINK_COMMENT, (comment: string, marks: string, at: number) => {
		// Obsidian shows this line, but it is written as a comment. Only the author knows which it is.
		if (isInParagraph(text, at, marks, linkEnd)) throw new Error(UNCLOSED_COMMENT);
		linkEnd = at + comment.length;
		return marks;
	});
	if (OPEN_LINK_COMMENT.test(text)) throw new Error(UNCLOSED_COMMENT);
	if (holdsProperties(text, afterHeader)) throw new Error(UNSURE_PROPERTIES);
	// Nothing marks where a review without a fence ends, so its text can't be told from the scene's.
	if (holdsReviewSection(text) || holdsMemoHeading(text) || /^[ \t]*(?:\x60{3,}|~{3,}|ImportedBy:\s*Editorialist)/im.test(text)) {
		throw new Error(UNPAIRED_FENCE);
	}
	return { text: text.replace(/\n{3,}/g, "\n\n").trim(), omittedBlocks, comments };
}

/** The text of `selection`, checked against the whole `note` it was selected in. */
function extractPassage(note: string, selection: string) {
	const clean = extractProse(note, false);
	// A selection can begin at a scene break. Only the full note can have properties.
	const part = extractProse(selection, true);
	// Reject selections inside private sections that lack their own delimiters.
	if (!clean.text.includes(part.text)) throw new Error(NOT_IN_TEXT);
	return { ...part, noteComments: clean.comments };
}

/** The selected passage as the copied instructions can hold it: its text as in a prepared file, and the author's questions to the reviewer. */
export function reviewPassage(title: string, note: string, selection: string): { text: string; omittedBlocks: number } {
	try {
		const part = extractPassage(note, selection);
		const questions = part.comments.filter(comment => comment.startsWith("%%") && noteHasAuthorQueryMarker(comment));
		if (!questions.every(question => part.noteComments.includes(question))) throw new Error(NOT_IN_TEXT);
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
