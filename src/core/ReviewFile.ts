import { stripAllReviewBlocks } from "./ReviewBlockFormat";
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
	context: ReviewTemplateContext;
}

export function reviewProse(raw: string): string {
	let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (/^---[ \t]*\n/.test(text)) {
		const header = /^---[ \t]*\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(text);
		if (!header) throw new Error("Check the closing line of the note properties.");
		text = text.slice(header[0].length);
	}
	// Remove private annotations before parsing review syntax. Never expand embeds.
	text = text.replace(/%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g, "")
		.replace(/!\[\[[^\]\n]*\]\]/g, "")
		.replace(/^ *(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1[ \t]*$/gm, "");
	text = stripAllReviewBlocks(text).text;
	if (/^[ \t]*(?:\x60{3,}|~{3,}|ImportedBy:\s*Editorialist|BatchId:)/im.test(text)) {
		throw new Error("Check the review block or code fence before preparing this scene.");
	}
	return text.replace(/\n{3,}/g, "\n\n").trim();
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
	for (const source of sources) {
		const clean = reviewProse(await read(source));
		const body = selection === undefined ? clean : reviewProse(selection);
		// A selection inside YAML, a private comment or a review block has no delimiters of its own.
		if (selection !== undefined && !clean.includes(body)) throw new Error("Select a passage in the scene text and try again.");
		if (!body) throw new Error("No manuscript text found in " + source.title + ".");
		words += body.split(/\s+/u).length;
		const route = source.sceneId ? "SceneId: " + source.sceneId : "Note: " + source.note;
		parts.push("## " + source.title + "\n\n" + route + "\n\n" + body);
	}
	const label = sources.length === 1 ? sources[0]!.title : book;
	const stem = label.replace(/[\\/:*?"<>|]/g, "-").replace(/^[. ]+/, "").slice(0, 64).trim() || "Manuscript";
	const name = stem + (selection === undefined ? " — Review.md" : " — Passage.md");
	return { name, content: parts.join("\n\n") + "\n", words, context: reviewContext(book, sources) };
}
