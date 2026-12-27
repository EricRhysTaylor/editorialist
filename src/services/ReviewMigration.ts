import { normalizePath, TFile, TFolder, type App } from "obsidian";
import {
	buildReview,
	isSafeBatchId,
	parseReview,
	type ExternalReviewInput,
	type ExternalReviewPackage,
} from "../core/review/ExternalReviewPackage";
import { computeNoteTextFingerprint } from "../core/review/SessionAxis";
import { REVIEW_BLOCK_FENCE } from "../core/ReviewBlockFormat";
import {
	normalizeReviewFieldKey,
	REVIEW_FIELD_PATTERN,
	REVIEW_OPERATION_KEYWORDS,
} from "../core/ReviewBlockGrammar";
import { ensureVaultFolderPath } from "../core/VaultFolders";
import { getSceneIdForFile, isSceneNoteForScope, type ActiveBookScopeInfo } from "../core/VaultScope";
import { isExternalReviewPass, type ReviewSweepRegistryEntry } from "../models/ReviewImport";
import type { ExternalReviewReceipt, ExternalReviewStore } from "./ExternalReviewStore";
import { saveOpenEditors } from "./SaveOpenEditors";

export const REVIEW_MIGRATION_BACKUPS_FOLDER = "Editorialist/Review migration backups";

/** Made by preview(). Only the object preview() returned can be run. */
export interface ReviewMigrationPlan {
	/** Scenes that still hold review blocks to move. */
	readonly sceneCount: number;
	/** Review passes those blocks belong to. */
	readonly batchCount: number;
}

export interface ReviewMigrationResult {
	sceneCount: number;
	batchCount: number;
	/** Null when there was nothing left to move. */
	backupPath: string | null;
}

export function migrationNotice(result: ReviewMigrationResult): string {
	if (!result.backupPath) return "These reviews were already moved. No new backup was needed.";
	const passes = result.batchCount === 1 ? "1 pass" : result.batchCount + " passes";
	const scenes = result.sceneCount === 1 ? "1 scene" : result.sceneCount + " scenes";
	return `Moved ${passes} from ${scenes}. Backup saved in ${REVIEW_MIGRATION_BACKUPS_FOLDER}.`;
}

export class ReviewMigrationError extends Error {
	constructor(
		readonly problems: readonly string[],
		/** False when a scene this run changed could not be put back. */
		readonly scenesUnchanged = true,
		options?: { cause?: unknown },
	) {
		super(problems.join(" "), options);
		this.name = "ReviewMigrationError";
	}
}

interface SceneBlock {
	batchId: string;
	block: string;
}

interface ScenePlan {
	path: string;
	sceneId: string;
	before: string;
	after: string;
	blocks: SceneBlock[];
}

interface PlanData {
	scope: ActiveBookScopeInfo;
	bookFolder: string;
	scenes: ScenePlan[];
	packages: ExternalReviewInput[];
}

interface LocatedBlock {
	start: number;
	end: number;
	/** The block with plain line endings, the form review files hold. */
	block: string;
}

interface Fence {
	start: number;
	end: number;
	info: string;
}

interface SceneIds {
	byPath: Map<string, string>;
	counts: Map<string, number>;
	/** Notes Obsidian has not read yet; any of them could hold a duplicate id. */
	unread: string[];
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : "Unexpected error.";
const cleanFolder = (folder: string): string => normalizePath(folder.trim()).replace(/\/+$/, "");
const sameId = (one: string | undefined, other: string): boolean => one?.trim().toLowerCase() === other.trim().toLowerCase();

const SECTION_LINE = new RegExp(`^={2,}\\s*(${REVIEW_OPERATION_KEYWORDS.join("|")})\\s*={2,}\\s*$`);

const MAX_BACKUP_COPIES = 9;

const stampSource = (batchId: string): string =>
	`BatchId\\s*:\\s*${batchId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`;

/** Every mention of the batch stamp, however damaged, quoted or indented. */
function countStamps(text: string, batchId: string): number {
	return [...text.matchAll(new RegExp(stampSource(batchId), "gi"))].length;
}

/** A stamp on its own line. In a note the pass does not list, a passing mention is not feedback. */
function hasStampLine(text: string, batchId: string): boolean {
	return new RegExp(`^[^\\S\\n]*${stampSource(batchId)}`, "im").test(text);
}

/**
 * Pairs the note's fences the way Markdown does. Null when one never closes:
 * then an earlier fence may have closed in the wrong place, and no pair in the
 * note can be trusted.
 */
function pairFences(text: string): Fence[] | null {
	const fences: Fence[] = [];
	let open: { start: number; marker: string; info: string } | null = null;
	let offset = 0;
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		const run = /^ {0,3}(`{3,}|~{3,})([\s\S]*)$/.exec(line);
		const marker = run?.[1] ?? "", info = run?.[2] ?? "";
		if (!open) {
			if (marker && !(marker.startsWith("`") && info.includes("`"))) open = { start: offset, marker, info: info.trim() };
		} else if (marker.startsWith(open.marker) && !info.trim()) {
			fences.push({ start: open.start, end: offset + line.length, info: open.info });
			open = null;
		}
		offset += raw.length + 1;
	}
	return open ? null : fences;
}

/** The text with plain line endings, or null when it mixes two kinds. */
function plainLines(text: string): string | null {
	const plain = text.replace(/\r\n/g, "\n");
	return plain === text || plain.replace(/\n/g, "\r\n") === text ? plain.includes("\r") ? null : plain : null;
}

/**
 * The batch's block, only when the note holds exactly one and its fence and
 * stamp are as an import wrote them. Anything else returns null.
 */
function locateBlock(text: string, batchId: string): LocatedBlock | null {
	if (countStamps(text, batchId) !== 1) return null;
	const [found, ...others] = (pairFences(text) ?? [])
		.filter((fence) => countStamps(text.slice(fence.start, fence.end), batchId) > 0);
	if (!found || others.length > 0 || found.info !== REVIEW_BLOCK_FENCE) return null;

	const block = plainLines(text.slice(found.start, found.end));
	if (block === null) return null;
	const shape = /^(`{3,})editorialist-review\n(?:[^\S\n]*\n)*BatchId: (\S+)\nImportedBy: Editorialist\n([\s\S]*)\n\1$/.exec(block);
	if (shape?.[2] !== batchId) return null;
	// createReviewBlock makes the fence longer than any run inside it. A run as
	// long, however indented, means the block's own closing fence is gone.
	const fence = shape[1] ?? "";
	if ([...(shape[3] ?? "").matchAll(/^[^\S\n]*(`{3,})/gm)].some((run) => (run[1] ?? "").length >= fence.length)) return null;
	return { start: found.start, end: found.end, block };
}

/**
 * Takes out what appendBlockToNote put in, a blank line and the block, so an
 * untouched import returns to the original text. Other whitespace stays.
 */
function removeBlock(text: string, { start, end }: LocatedBlock): string {
	const before = text.slice(0, start), after = text.slice(end);
	const newline = before.endsWith("\r\n\r\n") ? "\r\n" : "\n";
	if (!before.trim() || !before.endsWith(newline + newline)) return before + after;
	// Prose written right under the block keeps a blank line above it.
	const touchesProse = /^\r?\n(?!\r?\n|$)/.test(after);
	return before.slice(0, -newline.length * (touchesProse ? 1 : 2)) + after;
}

/** The last section's lines, or null when no section starts as an import writes it. */
function lastSection(block: string): { keyword: string; isMemo: boolean; lines: string[] } | null {
	const lines = block.split("\n").slice(1, -1);
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const keyword = SECTION_LINE.exec(lines[index] ?? "")?.[1];
		if (!keyword) continue;
		const rest = lines.slice(index + 1);
		const first = rest.findIndex((line) => line.trim() !== "");
		return { keyword, isMemo: keyword === "MEMO", lines: first === -1 ? [] : rest.slice(first) };
	}
	return null;
}

/**
 * Whether the block may end in the author's own prose. If the closing fence was
 * lost and a later bare fence took its place, the paragraphs between them look
 * like the end of the last field, and nothing in the note tells them apart.
 * Only accept the single-line shapes written by serializeGroup. Never scan
 * past unexpected text to resume at a field-looking paragraph.
 */
function mayEndInProse(block: string): boolean {
	const section = lastSection(block);
	if (!section) return true;
	const { lines, keyword } = section;
	while (lines.length && !lines.at(-1)?.trim()) lines.pop();
	if (!lines.length) return true;
	if (keyword === "MEMO" && lines.length === 1 && !REVIEW_FIELD_PATTERN.test(lines[0]!)) return false;
	const keys: string[] = [];
	for (const line of lines) {
		if (keys.at(-1) === "context" && /^- \d+\s+"/.test(line)) continue;
		const match = REVIEW_FIELD_PATTERN.exec(line);
		if (!match) return true;
		keys.push(normalizeReviewFieldKey(match[1] ?? ""));
	}
	const fields = keys.join(" ");
	if (keyword === "MEMO") return !/^(?:body|strengths(?: issues)?(?: notes)?|issues(?: notes)?)$/.test(fields);
	if (keyword === "QUERY") return !/^(?:sceneid )?question(?: answer)?(?: recommendation)?$/.test(fields);
	const payload = fields.replace(/^(?:sceneid )?(?:note )?(?:path )?(?:studioid )?/, "").replace(/(?: why)?(?: context)?$/, "");
	switch (keyword) {
		case "EDIT": return payload !== "original revised";
		case "CUT": return payload !== "target";
		case "EXPAND":
		case "CONDENSE": return payload !== "target" && payload !== "target suggestion";
		case "MOVE": return payload !== "target after" && payload !== "target before";
		default: return true;
	}
}

/** ImportEngine's hash of the pasted review. */
function contentHash(value: string): string {
	let hash = 2166136261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Whether what the registry kept at import time vouches for the block's last words. */
function matchesImport(block: string, entry: ReviewSweepRegistryEntry, path: string, sceneId: string): boolean {
	// A review pasted into one note is stored as pasted, plus the two stamp lines.
	const pasted = block.replace(`BatchId: ${entry.batchId}\nImportedBy: Editorialist\n`, "");
	if ([pasted, pasted.replace(/\n/g, "\r\n")].some((text) => contentHash(text) === entry.contentHash)) return true;

	const section = lastSection(block);
	if (!section?.isMemo) return false;
	const memo = section.lines.join("\n").trim();
	const prints = (entry.wordMemoLinks ?? [])
		.filter((link) => link.sceneId ? sameId(link.sceneId, sceneId) : link.path === path)
		.flatMap((link) => link.fingerprints);
	return [memo, memo.replace(/^Body: /, "")].some((text) => prints.includes(computeNoteTextFingerprint(text)));
}

/**
 * Moves review blocks that older imports wrote into scenes to review files.
 *
 * Every doubt stops the whole migration before anything is written. A run
 * saves the scenes' exact text, then the packages, reads all of it back, and
 * only then changes scenes. If Obsidian closes midway, previewing again picks
 * up from the saved packages. Registry entries are read, never changed.
 */
export class ReviewMigration {
	private readonly plans = new WeakMap<ReviewMigrationPlan, PlanData>();
	private running = false;

	constructor(private readonly app: App, private readonly store: ExternalReviewStore, private readonly cutFolder: () => string = () => "") {}

	/** Writes nothing. Throws a ReviewMigrationError listing every problem found. */
	async preview(book: ActiveBookScopeInfo | string, entries: ReviewSweepRegistryEntry[]): Promise<ReviewMigrationPlan> {
		const scope: ActiveBookScopeInfo = typeof book === "string" ? { sourceFolder: book, label: book, structured: false } : book;
		if (scope.unavailableReason || scope.target?.kind === "none" || scope.target?.kind === "note") {
			throw new ReviewMigrationError(["Choose the book before moving its reviews."]);
		}
		const folder = cleanFolder(scope.sourceFolder ?? "");
		if (!folder || !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) {
			throw new ReviewMigrationError(["Choose a book folder before moving its reviews."]);
		}
		await this.store.load();
		const problems: string[] = [];
		const ids = this.readSceneIds(scope);
		const texts = await this.readStampedNotes(scope);
		const allowedPaths = new Set(this.bookNotes(scope).map(file => file.path));
		const saved = await this.readPackages();
		const locations = new Map(this.store.list().map((item) => [item.batchId, item]));
		const packages: ExternalReviewInput[] = [];
		const blocksByPath = new Map<string, SceneBlock[]>();
		const seen = new Set<string>();

		for (const entry of entries) {
			const { batchId } = entry;
			if (isExternalReviewPass(batchId)) continue;
			const listed = [...new Set(entry.importedNotePaths)];
			const pkg = saved.get(batchId);
			const packagePaths = pkg ? locations.get(batchId)?.scenePaths ?? [] : [];
			const found = [...texts].filter(([path, text]) => listed.includes(path) || packagePaths.includes(path)
				? countStamps(text, batchId) > 0
				: hasStampLine(text, batchId)).map(([path]) => path);
			// Cleaned up, already moved, or another book's: nothing here to move.
			if (found.length === 0) continue;
			if (!isSafeBatchId(batchId)) {
				problems.push("A review pass has an ID that cannot be used as a folder name.");
				continue;
			}

			const report = (message: string): void => void problems.push(`${batchId}: ${message}`);
			if (seen.has(batchId.toLowerCase())) report("Two passes share this ID.");
			seen.add(batchId.toLowerCase());
			const status = this.store.status(batchId);
			if (status !== "ready" && status !== "missing") {
				report(`Its review file is ${status}. Check the Reviews folder.`);
				continue;
			}
			if (this.store.issues.some((issue) => issue.batchId === batchId)) {
				report("Its review file has not arrived completely. Let sync finish, then try again.");
				continue;
			}
			if (listed.some((path) => this.noteExists(path) && !allowedPaths.has(path))) report("It also has scenes outside this book.");
			if (!pkg && entry.activeBookSourceFolder && cleanFolder(entry.activeBookSourceFolder) !== folder) report("It was recorded for a different book folder.");
			if (pkg && cleanFolder(locations.get(batchId)?.bookFolder ?? pkg.bookFolder) !== folder) report("Its review file belongs to a different book folder.");
			if (!pkg) this.checkListedScenes(entry, listed, found, ids).forEach(report);

			const scenes: ExternalReviewInput["scenes"] = [];
			for (const path of found) {
				const block = locateBlock(texts.get(path) ?? "", batchId)?.block;
				if (block === undefined) {
					report(`The feedback in ${path} is not exactly one unaltered review block.`);
					continue;
				}
				const sceneId = ids.byPath.get(path);
				if (!sceneId || ids.counts.get(sceneId.toLowerCase()) !== 1) {
					report(`${path} needs an ID no other note in this book uses.`);
					continue;
				}
				if (pkg) {
					// By ID, so a scene renamed since the review file was saved still matches.
					const index = pkg.scenes.findIndex((scene) => sameId(scene.sceneId, sceneId));
					if (pkg.scenes[index]?.block !== block) {
						report(`The feedback in ${path} differs from its saved review file.`);
						continue;
					}
					const recorded = packagePaths[index];
					if (!recorded || (recorded !== path && this.noteExists(recorded))) {
						report(`Its review file does not say clearly that ${path} is the scene it belongs to.`);
						continue;
					}
				} else if (mayEndInProse(block) && !matchesImport(block, entry, path, sceneId)) {
					report(`The review block in ${path} ends with text that could be your own writing. Before you move or clean up this pass, check that none of your scene is inside the block.`);
					continue;
				}
				scenes.push({ path, sceneId, block });
				blocksByPath.set(path, [...(blocksByPath.get(path) ?? []), { batchId, block }]);
			}
			const input: ExternalReviewInput = pkg
				? { batchId, importedAt: pkg.importedAt, bookFolder: pkg.bookFolder, scenes: pkg.scenes }
				: { batchId, importedAt: entry.importedAt, bookFolder: folder, scenes };
			if (scenes.length > 0) {
				try {
					await buildReview(input);
					packages.push(input);
				} catch (error) {
					report(messageOf(error));
				}
			}
		}

		if (blocksByPath.size > 0) for (const path of ids.unread) problems.push(`Obsidian is still reading ${path}. Try again in a moment.`);
		const scenes: ScenePlan[] = [];
		for (const [path, blocks] of blocksByPath) {
			const before = texts.get(path) ?? "";
			let after = before;
			for (const { batchId, block } of blocks) {
				const located = locateBlock(after, batchId);
				if (located?.block !== block) {
					problems.push(`The review blocks in ${path} cannot be separated safely.`);
					break;
				}
				after = removeBlock(after, located);
			}
			scenes.push({ path, sceneId: ids.byPath.get(path) ?? "", before, after, blocks });
		}
		if (problems.length > 0) throw new ReviewMigrationError(problems);

		const plan: ReviewMigrationPlan = Object.freeze({ sceneCount: scenes.length, batchCount: packages.length });
		this.plans.set(plan, { scope, bookFolder: folder, scenes, packages });
		return plan;
	}

	/**
	 * Running a finished plan again changes nothing. On an error the scenes this
	 * run changed are put back, unless they have been edited since.
	 */
	async run(plan: ReviewMigrationPlan): Promise<ReviewMigrationResult> {
		const data = this.plans.get(plan);
		if (!data) throw new ReviewMigrationError(["Preview the migration before running it."]);
		if (this.running) throw new ReviewMigrationError(["A migration is already running."]);
		this.running = true;
		try {
			return await this.migrate(data);
		} finally {
			this.running = false;
		}
	}

	private async migrate(data: PlanData): Promise<ReviewMigrationResult> {
		const receipts: ExternalReviewReceipt[] = [];
		const changed = new Set<ScenePlan>();
		try {
			await this.store.load();
			this.checkSceneIds(data);
			const pending: ScenePlan[] = [];
			for (const scene of data.scenes) {
				await saveOpenEditors(this.app, scene.path);
				const text = await this.app.vault.read(this.sceneFile(scene.path));
				if (text === scene.after) {
					// A sync or manual cleanup can produce the same prose as a
					// finished migration. Only the exact saved reviews prove a retry.
					const available = this.store.blocksFor(scene.path, scene.sceneId);
					if (!scene.blocks.every(({ batchId, block }) =>
						this.store.status(batchId) === "ready" && available.includes(block))) throw this.changedError(scene.path);
					continue;
				}
				if (text !== scene.before) throw this.changedError(scene.path);
				pending.push(scene);
			}
			if (pending.length === 0) return { sceneCount: 0, batchCount: 0, backupPath: null };

			const batches = new Set(pending.flatMap((scene) => scene.blocks.map((item) => item.batchId)));
			const backupPath = await this.writeBackup(data.bookFolder, pending);
			for (const input of data.packages) {
				if (batches.has(input.batchId)) receipts.push(await this.store.create(input));
			}
			await this.verifyPackages(receipts, pending);
			// Finds an edit made meanwhile before the first scene is touched.
			for (const scene of pending) {
				if (await this.app.vault.read(this.sceneFile(scene.path)) !== scene.before) throw this.changedError(scene.path);
			}
			for (const scene of pending) {
				await saveOpenEditors(this.app, scene.path);
				await this.app.vault.process(this.sceneFile(scene.path), (text) => {
					if (text !== scene.before) throw this.changedError(scene.path);
					// Recorded first: a write that then fails may still have landed.
					changed.add(scene);
					return scene.after;
				});
			}
			return { sceneCount: pending.length, batchCount: batches.size, backupPath };
		} catch (cause) {
			const stuck = await this.undo([...changed], receipts);
			const outcome = stuck.length === 0
				? "Your scenes are as they were."
				: `These scenes changed and could not be put back: ${stuck.join(", ")}. Their feedback is in the Reviews folder and their earlier text is in ${REVIEW_MIGRATION_BACKUPS_FOLDER}.`;
			throw new ReviewMigrationError([messageOf(cause), outcome], stuck.length === 0, { cause });
		}
	}

	/** Returns the scenes left without their blocks. Packages stay if there are any. */
	private async undo(changed: ScenePlan[], receipts: ExternalReviewReceipt[]): Promise<string[]> {
		const stuck: string[] = [];
		for (const scene of changed.reverse()) {
			try {
				await saveOpenEditors(this.app, scene.path);
				await this.app.vault.process(this.sceneFile(scene.path), (text) => {
					if (text !== scene.after && text !== scene.before) throw this.changedError(scene.path);
					return scene.before;
				});
			} catch {
				stuck.push(scene.path);
			}
		}
		if (stuck.length > 0) return stuck;
		for (const receipt of receipts.reverse()) {
			try {
				await this.store.rollback(receipt);
			} catch (error) {
				// A package left behind is recognised by the next preview.
				console.warn("Editorialist could not remove a review file after a stopped migration.", error);
			}
		}
		return stuck;
	}

	/**
	 * Compares a pass that has no review file yet with the scenes recorded for
	 * it. A review file never gains scenes later, so one written while a scene is
	 * still syncing would leave that scene behind.
	 */
	private checkListedScenes(entry: ReviewSweepRegistryEntry, listed: readonly string[], found: readonly string[], ids: SceneIds): string[] {
		const problems: string[] = [];
		const gone = listed.filter((path) => !this.noteExists(path));
		const extra = found.filter((path) => !listed.includes(path));
		for (const path of listed) {
			if (!gone.includes(path) && !found.includes(path)) problems.push(`No feedback was found in ${path}. If it is still syncing, wait and try again.`);
		}
		// Renamed scenes account for every missing note, one for one. Otherwise
		// a holder may be a copy, or a scene may be missing.
		if (gone.length !== extra.length) {
			for (const path of extra) problems.push(`${path} holds its feedback but is not one of its scenes.`);
			for (const path of gone) problems.push(`${path} is missing.`);
			return problems;
		}
		for (const path of gone) {
			const id = entry.wordMemoLinks?.find((link) => link.path === path)?.sceneId;
			if (id && !extra.some((other) => sameId(ids.byPath.get(other), id))) problems.push(`${path} is missing, and no scene with its ID holds its feedback.`);
		}
		return problems;
	}

	private noteExists(path: string): boolean {
		return this.app.vault.getAbstractFileByPath(path) instanceof TFile;
	}

	private changedError(path: string): Error {
		return new Error(`${path} changed. Preview the migration again.`);
	}

	private sceneFile(path: string): TFile {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new Error(`${path} is missing. Preview the migration again.`);
		return file;
	}

	private bookNotes(scope: ActiveBookScopeInfo): TFile[] {
		return this.app.vault.getMarkdownFiles()
			.filter((file) => isSceneNoteForScope(this.app, file, scope, this.cutFolder()))
			.sort((a, b) => a.path < b.path ? -1 : 1);
	}

	private readSceneIds(scope: ActiveBookScopeInfo): SceneIds {
		const ids: SceneIds = { byPath: new Map(), counts: new Map(), unread: [] };
		for (const file of this.bookNotes(scope)) {
			if (file.stat.size > 0 && !this.app.metadataCache.getFileCache(file)) ids.unread.push(file.path);
			const id = getSceneIdForFile(this.app, file);
			if (!id) continue;
			ids.byPath.set(file.path, id);
			ids.counts.set(id.toLowerCase(), (ids.counts.get(id.toLowerCase()) ?? 0) + 1);
		}
		return ids;
	}

	private checkSceneIds(data: PlanData): void {
		const ids = this.readSceneIds(data.scope);
		if (data.scenes.length > 0 && ids.unread[0]) throw new Error(`Obsidian is still reading ${ids.unread[0]}. Try again in a moment.`);
		for (const { path, sceneId } of data.scenes) {
			if (ids.byPath.get(path) !== sceneId || ids.counts.get(sceneId.toLowerCase()) !== 1) throw this.changedError(path);
		}
	}

	private async readStampedNotes(scope: ActiveBookScopeInfo): Promise<Map<string, string>> {
		const texts = new Map<string, string>();
		for (const file of this.bookNotes(scope)) {
			const text = await this.app.vault.read(file);
			if (/BatchId/i.test(text)) texts.set(file.path, text);
		}
		return texts;
	}

	private async readPackages(): Promise<Map<string, ExternalReviewPackage>> {
		const { reviews } = await this.store.snapshot();
		const parsed = await Promise.all(reviews.map(({ review }) => parseReview(review)));
		return new Map(parsed.map((review) => [review.batchId, review]));
	}

	/** Reloads every package from the vault, and checks each scene will show its feedback. */
	private async verifyPackages(receipts: readonly ExternalReviewReceipt[], scenes: readonly ScenePlan[]): Promise<void> {
		await this.store.load();
		const saved = await this.readPackages();
		for (const { batchId, checksum } of receipts) {
			if (this.store.issues.some(issue => issue.batchId === batchId) || this.store.status(batchId) !== "ready" || saved.get(batchId)?.checksum !== checksum) throw new Error(`The review file for ${batchId} could not be verified.`);
		}
		for (const { path, sceneId, blocks } of scenes) {
			const available = this.store.blocksFor(path, sceneId);
			if (!blocks.every(({ block }) => available.includes(block))) throw new Error(`The review file does not show the feedback for ${path}.`);
		}
	}

	/** Named by its content, so a repeated run reuses it. Never overwrites. */
	private async writeBackup(bookFolder: string, scenes: readonly ScenePlan[]): Promise<string> {
		const text = `${JSON.stringify({
			kind: "editorialist-review-migration-backup",
			version: 1,
			bookFolder,
			scenes: scenes.map(({ path, sceneId, before, blocks }) => ({ path, sceneId, batchIds: blocks.map((item) => item.batchId), text: before })),
		}, null, "\t")}\n`;
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
		const name = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
		const isComplete = async (path: string): Promise<boolean> => {
			const saved = await this.app.vault.read(this.sceneFile(path));
			if (saved !== text) return false;
			const copies = (JSON.parse(saved) as { scenes: Array<{ text: string }> }).scenes;
			return copies.length === scenes.length && scenes.every((scene, index) => copies[index]?.text === scene.before);
		};
		const blocked = await ensureVaultFolderPath(this.app, REVIEW_MIGRATION_BACKUPS_FOLDER, { stopAtFile: true });
		if (blocked) throw new Error(`A file is in the place of the folder ${blocked}.`);
		// A backup cut short by sync or a crash stays as it is; the next one goes beside it.
		for (let copy = 1; copy <= MAX_BACKUP_COPIES; copy += 1) {
			const path = `${REVIEW_MIGRATION_BACKUPS_FOLDER}/${name}${copy === 1 ? "" : `-${copy}`}.json`;
			if (this.app.vault.getAbstractFileByPath(path)) {
				if (await isComplete(path)) return path;
				continue;
			}
			await this.app.vault.create(path, text);
			if (!await isComplete(path)) throw new Error(`The scene backup ${path} could not be verified.`);
			return path;
		}
		throw new Error(`The earlier backups in ${REVIEW_MIGRATION_BACKUPS_FOLDER} are damaged. No new one could be saved.`);
	}
}
