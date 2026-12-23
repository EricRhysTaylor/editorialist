import { REVIEW_BLOCK_FENCE } from "./ReviewBlockFormat";
import { holdsMemoHeading, holdsProperties, holdsReviewSection } from "./PrivateSections";
import { UNCLOSED_COMMENT } from "./CommentCheck";
import { removeCommentsAndFences, UNPAIRED_FENCE } from "./ProseScanner";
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

const UNSURE_PROPERTIES = "Check the closing line of the note properties.";
// A link that goes nowhere, whose title is a comment: [//]: # (a note). The title can start on the
// next line, ends its line, and can run on to the end of the paragraph.
const BREAK = String.raw`[ \t]*\n[ \t>]*`;
const LINK_START = String.raw`(?:\[[^[\]\n]+\]:(?:${BREAK}|[ \t]*)(?:#|<#?>)|\[(?://|comment)\]:(?:${BREAK}|[ \t]*)[^\s"'(]\S*)(?:${BREAK}|[ \t]+)`;
const linkTitle = (open: string, close: string): string =>
	String.raw`${open}(?:.*|[^${open}${close}\n]*(?:\n(?![ \t]*\n)[^${open}${close}\n]*)+)${close}`;
const LINK_TITLES = [linkTitle('"', '"'), linkTitle("'", "'"), linkTitle("\\(", "\\)")].join("|");
const LINK_COMMENT = new RegExp(String.raw`^((?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))*)[ \t]*${LINK_START}(?:${LINK_TITLES})[ \t]*$`, "gim");
const OPEN_LINK_COMMENT = new RegExp(String.raw`${LINK_START}["'(]`, "i");

export function reviewProse(raw: string): string {
	return extractProse(raw, false).text;
}

function extractProse(raw: string, passage: boolean) {
	let omittedBlocks = 0;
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
	}).replace(/!\[\[[^\]\n]*\]\]/g, "").replace(LINK_COMMENT, "$1");
	if (OPEN_LINK_COMMENT.test(text)) throw new Error(UNCLOSED_COMMENT);
	if (holdsProperties(text, afterHeader)) throw new Error(UNSURE_PROPERTIES);
	// Nothing marks where a review without a fence ends, so its text can't be told from the scene's.
	if (holdsReviewSection(text) || holdsMemoHeading(text) || /^[ \t]*(?:\x60{3,}|~{3,}|ImportedBy:\s*Editorialist)/im.test(text)) {
		throw new Error(UNPAIRED_FENCE);
	}
	return { text: text.replace(/\n{3,}/g, "\n\n").trim(), omittedBlocks };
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
			const clean = extractProse(await read(source), false);
			// A selection can begin at a scene break. Only the full note can have properties.
			const part = selection === undefined ? clean : extractProse(selection, true);
			body = part.text;
			if (!body) throw new Error("No manuscript text found.");
			// Reject selections inside private sections that lack their own delimiters.
			if (selection !== undefined && !clean.text.includes(body)) throw new Error("Select a passage in the scene text and try again.");
			omittedBlocks += part.omittedBlocks;
		} catch (error) {
			throw new Error("“" + source.title + "” — " + (error instanceof Error ? error.message : "Could not read this scene."));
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
