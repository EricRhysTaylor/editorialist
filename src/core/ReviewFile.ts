import { noteContainsReviewBlock, REVIEW_BLOCK_FENCE, stripAllReviewBlocks } from "./ReviewBlockFormat";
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

// Markdown's rules for a fenced block. Both fences are indented by at most three
// spaces, the closing one is the same character, at least as long and alone on its
// line, and a backtick opener has no other backtick on its line.
const FENCED_BLOCK = /^ {0,3}(\x60{3,}(?=[^\x60\n]*$)|~{3,}(?!~))([^\n]*)\n[\s\S]*?^ {0,3}\1(?:(?<=\x60)\x60*|(?<=~)~*)[ \t]*$/gm;
// A block indented further, as inside a list. It never spans a fence of the first
// kind, so it cannot hide one that was left open.
const INDENTED_FENCED_BLOCK = /^ {4,}(\x60{3,}(?=[^\x60\n]*$)|~{3,}(?!~))([^\n]*)\n(?:(?! {0,3}(?:\x60{3}|~{3}))[^\n]*\n)*?^ {4,}\1[ \t]*$/gm;

export function reviewProse(raw: string): string {
	return extractProse(raw, false).text;
}

function extractProse(raw: string, passage: boolean) {
	let omittedBlocks = 0;
	let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (!passage && /^---[ \t]*\n/.test(text)) {
		const header = /^---[ \t]*\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(text);
		if (!header) throw new Error("Check the closing line of the note properties.");
		text = text.slice(header[0].length);
	}
	// Remove private annotations before parsing review syntax. Never expand embeds.
	text = text.replace(/%%[\s\S]*?(?:(%%)|$)|<!--[\s\S]*?(?:(-->)|$)/g, (_, percent, html) => {
		if (!percent && !html) throw new Error("Close the unfinished comment before preparing this scene.");
		return "";
	})
		.replace(/!\[\[[^\]\n]*\]\]/g, "");
	// Older reviews can also be wrapped in an unlabelled Markdown fence.
	const omit = (block: string, _fence: string, language: string): string => {
		if (language.trim().toLowerCase() !== REVIEW_BLOCK_FENCE && !noteContainsReviewBlock(block)) omittedBlocks++;
		return "";
	};
	text = text.replace(FENCED_BLOCK, omit).replace(INDENTED_FENCED_BLOCK, omit);
	text = stripAllReviewBlocks(text).text;
	if (/^[ \t]*(?:\x60{3,}|~{3,}|ImportedBy:\s*Editorialist|BatchId:)/im.test(text)) {
		throw new Error("Check the review block or code fence before preparing this scene.");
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
