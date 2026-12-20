import { localDate } from "./planning/RevisionPlan";
import { buildAnchorFragments, formatAnchorBody } from "./EditorialismParser";
import { sceneNumberFromName } from "./SceneRelevance";
import { REVIEW_BLOCK_FENCE } from "./ReviewBlockFormat";
import type { ReviewImportBatch } from "../models/ReviewImport";
import type { ReviewSuggestion } from "../models/ReviewSuggestion";
import type { Editorialism } from "../models/Editorialism";

export type StudioKind = "comment" | "question" | "edit" | "cut" | "expand" | "condense";

export interface StudioItem {
	id: string;
	kind: StudioKind;
	sceneId: string;
	path: string;
	quote: string;
	note: string;
	replacement: string;
	tags: string[];
}

export interface StudioPass {
	title: string;
	author: string;
	folder: string;
	items: StudioItem[];
}

export interface StudioReceipt {
	type: "file" | "batch";
	key: string;
}

export interface StudioFeedback {
	folder: string;
	reviewer: string;
	items: (StudioItem & { answer: string })[];
}

export interface StudioBridge {
	checkFeedback(feedback: StudioFeedback): Promise<void>;
	savedReaderFeedback(feedback: StudioFeedback): Promise<Record<string, string>>;
	importReaderFeedback(feedback: StudioFeedback): Promise<StudioReceipt>;
	importFeedback(feedback: StudioFeedback): Promise<StudioReceipt>;
	importWord(folder: string, file: File): Promise<void>;
	isCleaned?(receipt: StudioReceipt): boolean;
	send(pass: StudioPass, linked: (receipt: StudioReceipt, ids: string[]) => Promise<void>): Promise<void>;
	status(receipt: StudioReceipt, items: StudioItem[]): Promise<Record<string, string>>;
	open(receipt: StudioReceipt, item: StudioItem): Promise<void>;
}

export function isDirective(item: StudioItem): boolean {
	return item.kind === "comment" || item.kind === "question";
}

function line(value: string): string {
	return value.replace(/\s+/g, " ").replace(/\[/g, "［").replace(/\]/g, "］").trim();
}

function directiveText(item: StudioItem): string {
	return (item.kind === "question" ? "Question · " : "") + line(item.note);
}

function numberOf(item: StudioItem): string | null {
	const n = sceneNumberFromName(item.path.split("/").pop() ?? "");
	return n === null ? null : String(n);
}

export function findDirective(document: Editorialism, item: StudioItem) {
	const matches = document.sections.flatMap(section => section.items).filter(row =>
		row.studioId === item.id);
	return matches.length === 1 ? matches[0] : undefined;
}

export function studioAgenda(pass: StudioPass, book: string, items: StudioItem[], role: "author" | "ai-editor" | "beta-reader" = "author") {
	const now = new Date();
	const day = localDate(now);
	const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, "0")).join(".");
	const suffix = day + " " + time;
	const title = line(pass.title) + " · " + suffix;
	const lines = ["---", "type: editorialism", "title: " + JSON.stringify(title), "book: " + JSON.stringify(book),
		"reviewer: " + JSON.stringify(pass.author), "reviewer_type: " + role, "status: in-progress",
		"created: " + day, "---", "", "# " + title, "", "## Writing Studio"];
	for (const item of items) {
		const scene = numberOf(item);
		if (!scene) throw new Error(`“${item.path.split("/").pop()}” needs a scene number for Studio comments and questions. Number the scene or keep the note in Studio.`);
		const tags = item.tags.map(line).filter(Boolean);
		lines.push("- [ ] " + directiveText(item) + " [scope:: " + scene + "] [studio:: " + item.id + "]" +
			(tags.length ? " [tags:: " + tags.join(", ") + "]" : ""));
		if (item.quote) {
			const fragments = buildAnchorFragments(item.quote.replace(/^["“]+|["”]+$/g, ""));
			if (!fragments) throw new Error(`Note ${items.indexOf(item) + 1} in ${item.path.split("/").pop()} needs a locatable quotation. Keep it in Studio or adjust the selection.`);
			lines.push("  - [ ] " + formatAnchorBody(scene, fragments));
		}
	}
	return { content: lines.join("\n") + "\n", title, book, reviewer: pass.author };
}

export function studioBatch(pass: StudioPass, edits: StudioItem[]): string {
	const fence = "\u0060\u0060\u0060";
	const lines = [fence + REVIEW_BLOCK_FENCE, "Reviewer: " + pass.author, "ReviewerType: author"];
	for (const item of edits) {
		if (!item.quote.trim() || (item.kind === "edit" && !item.replacement.trim()) || isDirective(item)) {
			throw new Error("An edit needs a passage and a replacement or an operation.");
		}
		lines.push("", "=== " + item.kind.toUpperCase() + " ===", "SceneId: " + item.sceneId, "StudioId: " + item.id,
			(item.kind === "edit" ? "Original: " : "Target: ") + JSON.stringify(item.quote));
		if (item.kind === "edit") lines.push("Revised: " + JSON.stringify(item.replacement));
		lines.push("Why: " + [line(pass.title), line(item.note), ...item.tags.map(line)].filter(Boolean).join(" · "));
	}
	return [...lines, fence].join("\n");
}

export function sameEdit(suggestion: ReviewSuggestion, item: StudioItem): boolean {
	if (suggestion.source.studioId && suggestion.source.studioId !== item.id) return false;
	if (suggestion.operation !== item.kind) return false;
	return suggestion.operation === "edit"
		? suggestion.payload.original === item.quote && suggestion.payload.revised === item.replacement
		: suggestion.payload.target === item.quote;
}

// Check the parsed batch against the selection before permitting the normal import.
// A Markdown fence, a review field in the prose, or a different route must never
// turn the author's selection into an unintended change.
export function verifyStudioBatch(batch: ReviewImportBatch, items: StudioItem[], author: string): void {
	if (batch.results.length !== items.length || batch.summary.totalMemos || !batch.groups.length ||
		batch.groups.some(group => !group.isReady) || batch.results.some((result, index) => {
			const item = items[index];
			return !item || result.resolvedPath !== item.path || result.routeStrategy !== "declared_scene_id" ||
				!["exact", "advisory"].includes(result.verificationStatus) ||
				// Verify what Studio sent. The directory may resolve an alias or keep a different profile role.
				result.suggestion.contributor.raw.rawName !== author.trim() || result.suggestion.contributor.raw.rawType !== "author" ||
				result.suggestion.source.studioId !== item.id || !sameEdit(result.suggestion, item);
		})) throw new Error("An edit could not be matched exactly. Check the author, scene, formatting and quoted text in Studio.");
}
