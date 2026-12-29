import { extractReviewBlocks, getReviewBlockBatchId, REVIEW_BLOCK_FENCE } from "../ReviewBlockFormat";
import { isPathInFolderScope } from "../VaultScope";

/** File format for reviews kept outside the scenes. Pure: no vault access. */
export const EXTERNAL_REVIEWS_FOLDER = "Editorialist/Reviews";
const FORMAT_VERSION = 1;
const REVIEW_KIND = "editorialist-external-review";
const EVENT_KIND = "editorialist-external-review-event";

export type ExternalReviewErrorCode = "invalid" | "corrupt" | "unsupported" | "unavailable" | "missing" | "collision" | "conflict";

export class ExternalReviewError extends Error {
	constructor(readonly code: ExternalReviewErrorCode, message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ExternalReviewError";
	}
}

export interface ExternalReviewScene {
	path: string;
	/** The note's own frontmatter id, never an id or name a reviewer declared. */
	sceneId?: string;
	block: string;
}

export interface ExternalReviewInput {
	batchId: string;
	importedAt: number;
	/** Empty means the whole vault. */
	bookFolder: string;
	scenes: ExternalReviewScene[];
}

export interface ExternalReviewPackage extends ExternalReviewInput {
	checksum: string;
}

const DECISIONS = ["pending", "accepted", "rejected", "deferred", "rewritten"] as const;
export type ExternalReviewDecision = (typeof DECISIONS)[number];
export type ExternalReviewEventType = "decision" | "archive" | "move" | "folder";

/**
 * One append-only fact about a package. `replaces` names the events its writer
 * had seen for the same subject, so two devices deciding apart leave two
 * unreplaced events: a visible conflict instead of a lost decision.
 */
export interface ExternalReviewEvent {
	id: string;
	batchId: string;
	/** Checksum of the package the event was written against. */
	review: string;
	at: number;
	type: ExternalReviewEventType;
	/** decision: the item key. move: the scene's index. archive: empty. */
	subject: string;
	/** decision: the decision. move: path in original book coordinates, or / followed by a vault path for a move out of the book. archive: archived or active. */
	value: string;
	replaces: string[];
}

const BATCH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
// No spaces, so an item key cannot carry a reviewer's or the author's prose.
const ITEM_KEY = /^[A-Za-z0-9][A-Za-z0-9:._#-]{0,159}$/;
const EVENT_ID = /^[a-z0-9][a-z0-9-]{7,63}$/;

export function isSafeBatchId(value: unknown): value is string {
	return typeof value === "string" && BATCH_ID.test(value) && !RESERVED_NAME.test(value);
}

export function isVaultPath(value: unknown): value is string {
	return typeof value === "string"
		&& !value.includes("\\")
		&& !/^[A-Za-z]:/.test(value)
		&& !Array.from(value).some((character) => character.charCodeAt(0) < 32)
		// A leading dot covers "." and "..", and hidden folders such as .obsidian.
		&& value.split("/").every((segment) => segment.trim() !== "" && !segment.startsWith("."));
}

export function isScenePath(value: unknown): value is string {
	return isVaultPath(value) && value.toLowerCase().endsWith(".md") && !isPathInFolderScope(value, EXTERNAL_REVIEWS_FOLDER);
}

function invalid(message: string): never {
	throw new ExternalReviewError("invalid", message);
}

function asObject(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid("The review data is not an object.");
}

function isTimestamp(value: unknown): value is number {
	return Number.isSafeInteger(value) && Number(value) >= 0;
}

async function checksum(value: unknown): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
	return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isStampedBlock(value: unknown, batchId: string): value is string {
	if (typeof value !== "string" || value.trim() !== value || !value.replace(/^`+/, "").startsWith(`${REVIEW_BLOCK_FENCE}\n`)) return false;
	const blocks = extractReviewBlocks(value);
	const block = blocks[0];
	return blocks.length === 1 && block?.source === "fenced" && block.startOffset === 0 && block.endOffset === value.length
		&& getReviewBlockBatchId(block.bodyText) === batchId;
}

export async function buildReview(input: unknown): Promise<ExternalReviewPackage> {
	const { batchId, importedAt, bookFolder, scenes: rawScenes } = asObject(input);
	if (!isSafeBatchId(batchId)) return invalid("The batch id cannot be used as a folder name.");
	if (!isTimestamp(importedAt)) return invalid("The import time is not valid.");
	if (typeof bookFolder !== "string" || (bookFolder !== "" && !isVaultPath(bookFolder))) return invalid("The book folder is not a vault folder.");
	if (!Array.isArray(rawScenes) || rawScenes.length === 0) return invalid("The review has no scenes.");

	const paths = new Set<string>(), ids = new Set<string>();
	const scenes = rawScenes.map((raw): ExternalReviewScene => {
		const { path, sceneId: rawId, block } = asObject(raw);
		if (!isScenePath(path) || (bookFolder && !isPathInFolderScope(path, bookFolder))) return invalid("A scene is outside the book folder.");
		if (rawId !== undefined && typeof rawId !== "string") return invalid("A scene id is not text.");
		const sceneId = rawId?.trim() || undefined;
		if (!isStampedBlock(block, batchId)) return invalid(`The review block for ${path} is not one complete block of this batch.`);
		if (paths.has(path.toLowerCase()) || (sceneId && ids.has(sceneId.toLowerCase()))) return invalid(`More than one scene in this review matches ${path}.`);
		paths.add(path.toLowerCase());
		if (sceneId) ids.add(sceneId.toLowerCase());
		return { path, ...(sceneId ? { sceneId } : {}), block };
	});
	const sum = await checksum([FORMAT_VERSION, batchId, importedAt, bookFolder, scenes.map((scene) => [scene.path, scene.sceneId ?? null, scene.block])]);
	return { batchId, importedAt, bookFolder, scenes, checksum: sum };
}

async function buildEvent(input: unknown): Promise<{ event: ExternalReviewEvent; checksum: string }> {
	const { id, batchId, review, at, type, subject, value, replaces } = asObject(input);
	if (typeof id !== "string" || !EVENT_ID.test(id) || !isSafeBatchId(batchId) || typeof review !== "string" || !isTimestamp(at)) return invalid("The review event is incomplete.");
	if (typeof subject !== "string" || typeof value !== "string") return invalid("The review event has no value.");
	if (!Array.isArray(replaces) || !replaces.every((item): item is string => typeof item === "string" && EVENT_ID.test(item) && item !== id)) return invalid("The review event's history is not valid.");
	const known = type === "decision" ? ITEM_KEY.test(subject) && (DECISIONS as readonly string[]).includes(value)
		: type === "move" ? /^\d{1,6}$/.test(subject) && isScenePath(value.startsWith("/") ? value.slice(1) : value)
			: type === "folder" ? subject === "" && isVaultPath(value)
			: type === "archive" && subject === "" && (value === "archived" || value === "active");
	if (!known) return invalid("The review event is not a known decision, move or archive change.");
	const event: ExternalReviewEvent = { id, batchId, review, at, type: type as ExternalReviewEventType, subject, value, replaces };
	return { event, checksum: await checksum([FORMAT_VERSION, id, batchId, review, at, type, subject, value, replaces]) };
}

export function serializeReview(review: ExternalReviewPackage): string {
	return `${JSON.stringify({ kind: REVIEW_KIND, version: FORMAT_VERSION, ...review }, null, "\t")}\n`;
}

export async function serializeEvent(input: ExternalReviewEvent): Promise<string> {
	const { event, checksum: sum } = await buildEvent(input);
	return `${JSON.stringify({ kind: EVENT_KIND, version: FORMAT_VERSION, ...event, checksum: sum }, null, "\t")}\n`;
}

async function parse<T>(text: string, kind: string, build: (raw: Record<string, unknown>) => Promise<{ value: T; checksum: string }>): Promise<T> {
	let raw: Record<string, unknown>;
	try {
		raw = asObject(JSON.parse(text));
	} catch (cause) {
		throw new ExternalReviewError("corrupt", "The review file is not readable JSON.", { cause });
	}
	if (raw.kind === kind && typeof raw.version === "number" && raw.version > FORMAT_VERSION) {
		throw new ExternalReviewError("unsupported", "The review file was written by a newer version.");
	}
	if (raw.kind !== kind || raw.version !== FORMAT_VERSION) throw new ExternalReviewError("corrupt", "The file is not a review file.");
	let built: { value: T; checksum: string };
	try {
		built = await build(raw);
	} catch (cause) {
		throw new ExternalReviewError("corrupt", "The review file is damaged.", { cause });
	}
	if (built.checksum !== raw.checksum) throw new ExternalReviewError("corrupt", "The review file was changed after it was written.");
	return built.value;
}

export function parseReview(text: string): Promise<ExternalReviewPackage> {
	return parse(text, REVIEW_KIND, async (raw) => {
		const value = await buildReview(raw);
		return { value, checksum: value.checksum };
	});
}

export function parseEvent(text: string): Promise<ExternalReviewEvent> {
	return parse(text, EVENT_KIND, async (raw) => {
		const built = await buildEvent(raw);
		return { value: built.event, checksum: built.checksum };
	});
}

/** Whether a text says it is an event, also when the rest of it is damaged. */
export const isEventText = (text: string): boolean => text.includes(EVENT_KIND);

/** The same for a review. */
export const isReviewText = (text: string): boolean => text.includes(REVIEW_KIND) && !isEventText(text);

export function eventBelongsTo(event: ExternalReviewEvent, review: ExternalReviewPackage): boolean {
	return event.batchId === review.batchId && event.review === review.checksum
		&& (event.type !== "move" || Number(event.subject) < review.scenes.length);
}

/** The events nothing later replaced. More than one distinct value is a conflict. */
export function currentEvents(events: readonly ExternalReviewEvent[], type: ExternalReviewEventType, subject: string): ExternalReviewEvent[] {
	const related = events.filter((event) => event.type === type && event.subject === subject);
	const replaced = new Set(related.flatMap((event) => event.replaces));
	return related.filter((event) => !replaced.has(event.id));
}

export function hasConflict(events: readonly ExternalReviewEvent[]): boolean {
	return new Set(events.map((event) => event.value)).size > 1;
}
