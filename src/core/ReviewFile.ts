import { REVIEW_BLOCK_FENCE } from "./ReviewBlockFormat";
import { normalizeReviewFieldKey, REVIEW_FIELD_PATTERN, REVIEW_METADATA_KEYS, REVIEW_SECTION_HEADER_PATTERN } from "./ReviewBlockGrammar";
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
// Properties below a blank line: Obsidian shows them as text, but they are not prose.
const LOW_PROPERTIES = /^(?:[ \t]*\n)+---[ \t]*\n[\w"'][^:\n]*:(?:[ \t][^\n]*)?\n(?:(?:[\w"'][^:\n]*:(?:[ \t][^\n]*)?|[ \t][^\n]*|-[ \t][^\n]*|#[^\n]*|)\n)*(?:---|\.\.\.)[ \t]*(?:\n|$)/;
// A link that goes nowhere, whose title is a comment: [//]: # (a note).
// The title ends its line, and can run on to the end of the paragraph.
const LINK_START = String.raw`^((?:[ \t]*>)*)[ \t]*\[[^\]\n]+\]:[ \t]*(?:#|<>)[ \t]+`;
const linkTitle = (open: string, close: string): string =>
	`${open}(?:.*|[^${open}${close}\\n]*(?:\\n(?![ \\t]*\\n)[^${open}${close}\\n]*)+)${close}`;
const LINK_COMMENT = new RegExp(`${LINK_START}(?:${linkTitle('"', '"')}|${linkTitle("'", "'")}|${linkTitle("\\(", "\\)")})[ \\t]*$`, "gm");
const OPEN_LINK_COMMENT = new RegExp(`${LINK_START}["'(]`, "m");
// The fields a review writes under its section headers.
const REVIEW_FIELDS = new Set(["after", "answer", "before", "body", "context", "id", "issues", "note", "notes", "original", "path", "question",
	"recommendation", "revised", "scene", "sceneid", "strengths", "studioid", "suggestion", "target", "why"]);

// The ones only a review has, wherever they are in a section.
const SURE_FIELDS = new Set(["answer", "issues", "original", "question", "recommendation", "revised", "sceneid", "strengths", "suggestion", "target"]);
// The details that make every section under them a review's.
const REVIEWER_FIELDS = new Set(["importedby", "reviewer", "reviewertype"]);

/**
 * Whether `text` holds a review section. A header alone can be prose: a title
 * such as "# Memo", or a line such as "*Move*". Only `===` marks, a review's
 * fields under it, or a reviewer's details above it make it a review's. The
 * dividers that some reviews have between their lines don't count.
 */
function holdsReviewSection(text: string): boolean {
	const lines = text.split("\n").map((line) => line.trim()).filter((line) => /[\p{L}\p{N}]/u.test(line));
	let reviewer = false;
	let details = false;
	let section = -1;
	return lines.some((line, index) => {
		if (REVIEW_SECTION_HEADER_PATTERN.test(line)) {
			section = index;
			return reviewer || details || line.startsWith("==");
		}
		const field = normalizeReviewFieldKey(REVIEW_FIELD_PATTERN.exec(line)?.[1] ?? "");
		reviewer ||= REVIEWER_FIELDS.has(field);
		details = Boolean(field) && (details || REVIEW_METADATA_KEYS.has(field));
		return section !== -1 && (SURE_FIELDS.has(field) || (section === index - 1 && REVIEW_FIELDS.has(field)));
	});
}

export function reviewProse(raw: string): string {
	return extractProse(raw, false).text;
}

function extractProse(raw: string, passage: boolean) {
	let omittedBlocks = 0;
	let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (!passage && /^---[ \t]*\n/.test(text)) {
		const header = /^---[ \t]*\n[\s\S]*?^---[ \t]*(?:\n|$)/m.exec(text);
		// Obsidian does not end the properties at a line of dots, so what follows one may still be properties.
		if (!header || /^\.\.\.[ \t]*$/m.test(header[0])) throw new Error(UNSURE_PROPERTIES);
		text = text.slice(header[0].length);
	} else if (!passage && LOW_PROPERTIES.test(text)) {
		throw new Error(UNSURE_PROPERTIES);
	}
	// Remove private annotations before parsing review syntax. Never expand embeds.
	text = removeCommentsAndFences(text, (block, language) => {
		// Older reviews can also be wrapped in an unlabelled Markdown fence.
		if (language.trim().toLowerCase() !== REVIEW_BLOCK_FENCE && !holdsReviewSection(block)) omittedBlocks++;
	}).replace(/!\[\[[^\]\n]*\]\]/g, "").replace(LINK_COMMENT, "$1");
	if (OPEN_LINK_COMMENT.test(text)) throw new Error(UNCLOSED_COMMENT);
	// Nothing marks where a review without a fence ends, so its text can't be told from the scene's.
	if (holdsReviewSection(text) || /^[ \t]*(?:\x60{3,}|~{3,}|ImportedBy:\s*Editorialist|BatchId:)/im.test(text)) {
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
